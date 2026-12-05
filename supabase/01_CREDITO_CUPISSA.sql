-- No reemplaza funciones existentes de crédito, autenticación o sincronización.
begin;
alter table public.clientes_web add column if not exists cedula text;
create table if not exists public.cupissa_credito_solicitudes (
 id uuid primary key default gen_random_uuid(),
 token_hash text unique not null,
 correo text not null,
 telefono text not null,
 cedula text not null,
 monto bigint not null check (monto>0 and monto<=1000000000),
 meses_max int not null check (meses_max between 1 and 36),
 creado_por uuid not null references auth.users(id),
 creado_en timestamptz not null default now(),
 vence_en timestamptz not null default now()+interval '7 days',
 entregado_en timestamptz,
 cliente_id uuid references public.clientes(id) on delete set null,
 propietario_auth uuid references auth.users(id) on delete set null,
 resultado jsonb,
 revocado boolean not null default false
);
alter table public.cupissa_credito_solicitudes enable row level security;
revoke all on public.cupissa_credito_solicitudes from public,anon,authenticated;
grant select,insert,update on public.cupissa_credito_solicitudes to service_role;

create or replace function public.cupissa_credito_telefono(p text)
returns text language sql immutable set search_path=pg_catalog as $$
 select regexp_replace(regexp_replace(coalesce(p,''),'[^0-9]','','g'),'^57(3[0-9]{9})$','\1');
$$;
-- Lectura por correo exacto. No devuelve contraseñas ni información de terceros.
create or replace function public.cupissa_credito_consultar(p_correo text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare c public.clientes%rowtype; w public.clientes_web%rowtype; em text:=lower(btrim(p_correo)); n int;
begin
 select count(*) into n from public.clientes where lower(btrim(correo::text))=em;
 if n>1 then raise exception 'Correo duplicado en clientes; revisar antes de continuar.'; end if;
 select * into c from public.clientes where lower(btrim(correo::text))=em;
 select count(*) into n from public.clientes_web where lower(btrim(correo::text))=em;
 if n>1 then raise exception 'Correo duplicado en clientes_web; revisar antes de continuar.'; end if;
 select * into w from public.clientes_web where lower(btrim(correo::text))=em;
 if w.id is not null and w.cliente_id is not null and (c.id is null or w.cliente_id<>c.id) then
  raise exception 'El perfil web no tiene un vínculo de crédito coherente. Revisar en administración.';
 end if;
 if c.id is null then return jsonb_build_object('existente',false,'perfil_web',w.id is not null,'cupo',300000,'nombres',w.nombres,'apellidos',w.apellidos,'telefono',w.telefono,'cedula',to_jsonb(w)->>'cedula'); end if;
 if c.cupo_disponible is null then raise exception 'El cliente no tiene un cupo disponible definido.'; end if;
 return jsonb_build_object('existente',true,'perfil_web',w.id is not null,'cliente_id',c.id,'cupo',greatest(0,floor(c.cupo_disponible)),
 'nombres',coalesce(nullif(w.nombres,''),split_part(c.nombre,' ',1)),
 'apellidos',coalesce(nullif(w.apellidos,''),btrim(substr(c.nombre,length(split_part(c.nombre,' ',1))+1))),
 'telefono',coalesce(nullif(btrim(c.telefono::text),''),w.telefono::text),'cedula',coalesce(nullif(btrim(to_jsonb(c)->>'cedula'),''),to_jsonb(w)->>'cedula'),
 'requiere_sincronizar',public.cupissa_credito_telefono(c.telefono::text)='' or coalesce(btrim(to_jsonb(c)->>'cedula'),'')='' or (w.id is not null and (public.cupissa_credito_telefono(w.telefono::text)<>public.cupissa_credito_telefono(c.telefono::text) or regexp_replace(coalesce(to_jsonb(w)->>'cedula',''),'[^0-9]','','g')<>regexp_replace(coalesce(to_jsonb(c)->>'cedula',''),'[^0-9]','','g'))));
end $$;

-- Corrección explícita, desde un administrador ya autenticado por la Edge.
-- Conserva las fichas y sus IDs y no modifica cupos, créditos, pedidos o correo.
create or replace function public.cupissa_credito_corregir_identidad(
 p_correo text,p_telefono text,p_cedula text,p_telefono_anterior text,p_cedula_anterior text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare em text:=lower(btrim(p_correo)); info jsonb; c public.clientes%rowtype; w public.clientes_web%rowtype;
begin
 if p_telefono is null or p_telefono !~ '^3[0-9]{9}$' or p_cedula is null or p_cedula !~ '^[0-9]{5,15}$' then
  raise exception 'Teléfono o cédula inválidos.';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('cupissa-credit-email:'||em,0));
 perform pg_advisory_xact_lock(hashtextextended('cupissa-credit-phone:'||p_telefono,0));
 perform pg_advisory_xact_lock(hashtextextended('cupissa-credit-id:'||p_cedula,0));
 info:=public.cupissa_credito_consultar(em);
 if not ((info->>'existente')::boolean or (info->>'perfil_web')::boolean) then raise exception 'Cliente no encontrado; consulta de nuevo.'; end if;
 if public.cupissa_credito_telefono(info->>'telefono')<>public.cupissa_credito_telefono(p_telefono_anterior)
  or regexp_replace(coalesce(info->>'cedula',''),'[^0-9]','','g')<>regexp_replace(coalesce(p_cedula_anterior,''),'[^0-9]','','g') then
  raise exception 'Los datos cambiaron desde la consulta. Consulta el correo de nuevo.';
 end if;
 select * into w from public.clientes_web where lower(btrim(correo::text))=em for update;
 select * into c from public.clientes where lower(btrim(correo::text))=em for update;
 if exists(select 1 from public.clientes x where x.id is distinct from c.id and
  (public.cupissa_credito_telefono(x.telefono::text)=p_telefono or regexp_replace(coalesce(to_jsonb(x)->>'cedula',''),'[^0-9]','','g')=p_cedula))
 or exists(select 1 from public.clientes_web x where x.id is distinct from w.id and
  (public.cupissa_credito_telefono(x.telefono::text)=p_telefono or regexp_replace(coalesce(to_jsonb(x)->>'cedula',''),'[^0-9]','','g')=p_cedula)) then
  raise exception 'El teléfono o la cédula pertenecen a otro cliente; no se modificó ninguna ficha.';
 end if;
 if c.id is not null then
  update public.clientes set telefono=x.telefono,cedula=x.cedula
   from jsonb_populate_record(null::public.clientes,jsonb_build_object('telefono',p_telefono,'cedula',p_cedula)) x where clientes.id=c.id;
 end if;
 if w.id is not null then
  update public.clientes_web set telefono=x.telefono,cedula=x.cedula
   from jsonb_populate_record(null::public.clientes_web,jsonb_build_object('telefono',p_telefono,'cedula',p_cedula)) x where clientes_web.id=w.id;
 end if;
 return public.cupissa_credito_consultar(em);
end $$;
revoke all on function public.cupissa_credito_corregir_identidad(text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.cupissa_credito_corregir_identidad(text,text,text,text,text) to service_role;

-- Una transacción: verifica el correo Auth, el enlace, identidad y límite; crea las
-- dos fichas únicamente si el correo no existe. No crea deuda ni consume cupo.
create or replace function public.cupissa_credito_formalizar(
 p_hash text,p_uid uuid,p_nombres text,p_apellidos text,p_meses int,p_frecuencia text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare s public.cupissa_credito_solicitudes%rowtype; info jsonb; c public.clientes%rowtype; w public.clientes_web%rowtype;
 em text; limite int; cupo bigint; inicial bigint; financiado bigint; cuotas int; cuota bigint; ultima bigint;
 nombre text:=upper(btrim(p_nombres)); apellido text:=upper(btrim(p_apellidos)); resultado jsonb;
begin
 select * into s from public.cupissa_credito_solicitudes where token_hash=p_hash for update;
 if not found or s.revocado or s.vence_en<=now() then raise exception 'El enlace no está disponible o venció.'; end if;
 select lower(btrim(email)) into em from auth.users where id=p_uid and email_confirmed_at is not null;
 if em is null or em<>s.correo or (s.propietario_auth is not null and s.propietario_auth<>p_uid) then raise exception 'Verifica el correo al que fue enviada la invitación.'; end if;
 if nombre is null or apellido is null or char_length(nombre) not between 1 and 100 or char_length(apellido) not between 1 and 100 then raise exception 'Completa nombres y apellidos.'; end if;
 if p_frecuencia is null or p_frecuencia not in ('MENSUAL','QUINCENAL','SEMANAL') then raise exception 'Frecuencia inválida.'; end if;
 -- Serializa altas de la misma identidad y evita duplicados entre solicitudes.
 perform pg_advisory_xact_lock(hashtextextended('cupissa-credit-email:'||em,0));
 perform pg_advisory_xact_lock(hashtextextended('cupissa-credit-phone:'||s.telefono,0));
 perform pg_advisory_xact_lock(hashtextextended('cupissa-credit-id:'||s.cedula,0));
 info:=public.cupissa_credito_consultar(em);
 select * into w from public.clientes_web where lower(btrim(correo::text))=em for update;
 if w.id is not null and w.auth_user_id is not null and w.auth_user_id<>p_uid then raise exception 'El perfil web pertenece a otra cuenta. Contacta a CUPISSA.'; end if;
 limite:=case when coalesce((info->>'existente')::boolean,false) and s.cliente_id is null then least(3,s.meses_max) when s.cliente_id is null then least(3,s.meses_max) else s.meses_max end;
 if p_meses is null or p_meses not between 1 and limite then raise exception 'Plazo no permitido.'; end if;
 if (info->>'existente')::boolean then
  select * into c from public.clientes where id=(info->>'cliente_id')::uuid for update;
  if s.cliente_id is not null and s.cliente_id<>c.id then raise exception 'El vínculo de esta solicitud cambió; solicita una nueva invitación.'; end if;
  if public.cupissa_credito_telefono(c.telefono::text)<>s.telefono or regexp_replace(coalesce(to_jsonb(c)->>'cedula',''),'[^0-9]','','g')<>s.cedula then raise exception 'Los datos de identificación cambiaron. Contacta a CUPISSA.'; end if;
 else
  if s.cliente_id is not null then raise exception 'El cliente original ya no está disponible.'; end if;
  if w.id is not null and nullif(public.cupissa_credito_telefono(w.telefono::text),'') is not null and public.cupissa_credito_telefono(w.telefono::text)<>s.telefono then raise exception 'El teléfono del perfil existente no coincide. Contacta a CUPISSA.'; end if;
  if exists(select 1 from public.clientes x where public.cupissa_credito_telefono(x.telefono::text)=s.telefono or regexp_replace(coalesce(to_jsonb(x)->>'cedula',''),'[^0-9]','','g')=s.cedula)
     or exists(select 1 from public.clientes_web x where lower(btrim(coalesce(x.correo::text,'')))<>em and (public.cupissa_credito_telefono(x.telefono::text)=s.telefono or regexp_replace(coalesce(to_jsonb(x)->>'cedula',''),'[^0-9]','','g')=s.cedula or x.auth_user_id=p_uid)) then
    raise exception 'El teléfono o documento ya está vinculado a otra cuenta. Contacta a CUPISSA.';
  end if;
  insert into public.clientes(nombre,telefono,cedula,correo,password,cupo_total,cupo_disponible)
  select x.nombre,x.telefono,x.cedula,x.correo,x.password,x.cupo_total,x.cupo_disponible from jsonb_populate_record(null::public.clientes,jsonb_build_object('nombre',nombre||' '||apellido,'telefono',s.telefono,'cedula',s.cedula,'correo',em,'password',gen_random_uuid()::text||gen_random_uuid()::text,'cupo_total',300000,'cupo_disponible',300000)) x returning * into c;
 end if;
 if w.id is null then
  insert into public.clientes_web(cliente_id,auth_user_id,nombres,apellidos,telefono,correo,cedula)
  select x.cliente_id,x.auth_user_id,x.nombres,x.apellidos,x.telefono,x.correo,x.cedula from jsonb_populate_record(null::public.clientes_web,jsonb_build_object('cliente_id',c.id,'auth_user_id',p_uid,'nombres',nombre,'apellidos',apellido,'telefono',s.telefono,'correo',em,'cedula',s.cedula)) x;
 elsif w.cliente_id is null or w.auth_user_id is null then
  update public.clientes_web set cliente_id=c.id,auth_user_id=p_uid where id=w.id;
  if not (info->>'existente')::boolean then
   update public.clientes_web set cedula=x.cedula from jsonb_populate_record(null::public.clientes_web,jsonb_build_object('cedula',s.cedula)) x where clientes_web.id=w.id;
  end if;
 end if;
 select * into c from public.clientes where id=c.id;
 cupo:=greatest(0,floor(c.cupo_disponible)::bigint);
 inicial:=greatest(ceil(s.monto*0.10)::bigint,s.monto-cupo);
 financiado:=s.monto-inicial;
 cuotas:=p_meses*case p_frecuencia when 'SEMANAL' then 4 when 'QUINCENAL' then 2 else 1 end;
 if financiado=0 then cuotas:=0;cuota:=0;ultima:=0;
 else cuotas:=least(cuotas,financiado::int);cuota:=financiado/cuotas;ultima:=financiado-cuota*(cuotas-1); end if;
 resultado:=jsonb_build_object('referencia',s.id,'nombres',nombre,'apellidos',apellido,'monto',s.monto,'cupo',cupo,'inicial',inicial,'financiado',financiado,'meses',p_meses,'frecuencia',p_frecuencia,'cuotas',cuotas,'cuota',cuota,'ultima',ultima);
 update public.cupissa_credito_solicitudes set propietario_auth=p_uid,resultado=resultado,entregado_en=coalesce(entregado_en,now()) where id=s.id;
 return resultado;
end $$;
revoke all on function public.cupissa_credito_consultar(text) from public,anon,authenticated;
revoke all on function public.cupissa_credito_formalizar(text,uuid,text,text,int,text) from public,anon,authenticated;
grant execute on function public.cupissa_credito_consultar(text) to service_role;
grant execute on function public.cupissa_credito_formalizar(text,uuid,text,text,int,text) to service_role;
commit;
