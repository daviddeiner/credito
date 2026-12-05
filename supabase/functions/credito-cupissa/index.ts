import {createClient} from 'npm:@supabase/supabase-js@2';
const env=(n:string)=>Deno.env.get(n)||'';
const db=createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false,autoRefreshToken:false}});
const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info','Access-Control-Allow-Methods':'POST,OPTIONS','Cache-Control':'no-store'};
const out=(data:unknown,status=200)=>Response.json(data,{status,headers});
const text=(x:unknown)=>String(x??'').trim();
const email=(x:unknown)=>text(x).toLowerCase();
const digits=(x:unknown)=>text(x).replace(/\D/g,'');
const phoneDigits=(x:unknown)=>digits(x).replace(/^57(?=3\d{9}$)/,'');
const validEmail=(x:string)=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)&&x.length<=254;
const tokenHash=async(t:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(t))),v=>v.toString(16).padStart(2,'0')).join('');
const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
const esc=(v:unknown)=>text(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]||c));
async function identity(req:Request){
 const token=text(req.headers.get('authorization')).replace(/^Bearer\s+/i,'');
 const {data,error}=await db.auth.getUser(token);
 if(error||!data.user?.email_confirmed_at)throw new Error('Inicia sesión con tu correo verificado.');
 return {user:data.user,scoped:createClient(env('SUPABASE_URL'),env('SUPABASE_ANON_KEY'),{auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:'Bearer '+token}}})};
}
async function lookup(em:string){
 if(!validEmail(em))throw new Error('Correo inválido.');
 const {data,error}=await db.rpc('cupissa_credito_consultar',{p_correo:em});
 if(error)throw new Error(error.message);
 return data;
}
async function mail(to:string,link:string,id:string){
 if(!env('CUPISSA_MAILER_URL')||!env('CUPISSA_MAILER_SECRET'))throw new Error('Configura el servicio de correo CUPISSA.');
 const secret=env('CUPISSA_MAILER_SECRET');
 const res=await fetch(env('CUPISSA_MAILER_URL'),{method:'POST',headers:{'content-type':'application/json','x-cupissa-mailer-secret':secret},body:JSON.stringify({to,subject:'Tu invitación a Crédito Cupissa',fromName:'CUPISSA',idempotencyKey:'credito-cupissa:'+id,secret,text:'Consulta tu cupo y elige tus cuotas: '+link+'\nEste enlace privado vence en 7 días.',html:'<div style="background:#fff5fa;padding:30px;font-family:Arial"><div style="max-width:520px;margin:auto;background:white;border-radius:18px;padding:28px"><h1 style="color:#d91b77">Crédito Cupissa</h1><p>Tu solicitud está lista. Consulta tu cupo disponible, elige cómo pagar y formaliza con nuestro equipo.</p><p><a style="background:#d91b77;color:white;padding:14px 22px;display:inline-block;border-radius:10px;text-decoration:none" href="'+esc(link)+'">Consultar mi crédito</a></p><p>Enlace privado válido durante 7 días. No lo compartas.</p></div></div>'})});
 const result=await res.json().catch(()=>null);if(!res.ok||result?.ok!==true)throw new Error('El correo no pudo enviarse. Puedes copiar el enlace y compartirlo manualmente.');
}
Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response(null,{headers});
 if(req.method!=='POST')return out({ok:false,error:'Método no permitido'},405);
 try{
 const b=await req.json(), action=text(b.action);
 const {user,scoped}=await identity(req);
 if(['admin_check','lookup','generate'].includes(action)){
  const a=await scoped.rpc('is_cupissa_admin');
  if(a.error||a.data!==true)return out({ok:false,error:'Acceso exclusivo de administración.'},403);
  if(action==='admin_check')return out({ok:true});
  const em=email(b.correo);let info=await lookup(em);
  if(action==='lookup')return out({ok:true,...info});
  const phone=phoneDigits(b.telefono),cedula=digits(b.cedula),monto=Number(b.monto),meses=Number(b.meses);
  if(!/^3\d{9}$/.test(phone)||!/^\d{5,15}$/.test(cedula)||!Number.isSafeInteger(monto)||monto<1||monto>1e9||!Number.isInteger(meses)||meses<1||meses>36)throw new Error('Verifica teléfono, cédula, monto y plazo.');
  if((info.existente||info.perfil_web)&&(phoneDigits(info.telefono)!==phone||digits(info.cedula)!==cedula||info.requiere_sincronizar)){
   if(b.confirmar_actualizacion!==true)throw new Error('Confirma la actualización del teléfono y la cédula en el formulario.');
   const {data,error}=await db.rpc('cupissa_credito_corregir_identidad',{p_correo:em,p_telefono:phone,p_cedula:cedula,p_telefono_anterior:text(b.telefono_anterior),p_cedula_anterior:text(b.cedula_anterior)});
   if(error)throw new Error(error.message);info=data;
  }
  if(!env('CUPISSA_CREDITO_URL'))throw new Error('Configura CUPISSA_CREDITO_URL con la dirección publicada.');
  const base=new URL(env('CUPISSA_CREDITO_URL'));
  if(base.protocol!=='https:')throw new Error('Configura una URL HTTPS para Crédito Cupissa.');
  const t=random(),hash=await tokenHash(t),link=new URL('solicitud/',base.href.endsWith('/')?base.href:base.href+'/');link.hash=t;
  const {data,error}=await db.from('cupissa_credito_solicitudes').insert({token_hash:hash,correo:em,telefono:phone,cedula,monto,meses_max:info.existente?meses:Math.min(3,meses),creado_por:user.id,cliente_id:info.cliente_id||null}).select('id').single();
  if(error)throw new Error(error.message);
  try{await mail(em,link.href,data.id);return out({ok:true,link:link.href,correo_enviado:true});}
  catch(e){return out({ok:true,link:link.href,correo_enviado:false,warning:e instanceof Error?e.message:'Correo no confirmado'});}
 }
 if(!['view','formalize'].includes(action))return out({ok:false,error:'Acción inválida'},400);
 const t=text(b.token);if(!/^[a-f0-9]{64}$/.test(t))throw new Error('Enlace inválido.');
 const hash=await tokenHash(t);
 const {data:s,error}=await db.from('cupissa_credito_solicitudes').select('*').eq('token_hash',hash).maybeSingle();
 if(error||!s||s.revocado||Date.parse(s.vence_en)<=Date.now()||email(user.email)!==s.correo||(s.propietario_auth&&s.propietario_auth!==user.id))throw new Error('Enlace inválido, vencido o asociado a otro correo.');
 const info=await lookup(s.correo);
 if(s.cliente_id&&info.cliente_id!==s.cliente_id)throw new Error('El vínculo de la solicitud cambió. Contacta a CUPISSA.');
 if(action==='view')return out({ok:true,monto:s.monto,cupo:info.cupo,meses_max:s.cliente_id?s.meses_max:Math.min(3,s.meses_max),nombres:info.nombres||'',apellidos:info.apellidos||''});
 const {data:r,error:re}=await db.rpc('cupissa_credito_formalizar',{p_hash:hash,p_uid:user.id,p_nombres:text(b.nombres),p_apellidos:text(b.apellidos),p_meses:Number(b.meses),p_frecuencia:text(b.frecuencia)});
 if(re)throw new Error(re.message);
 return out({ok:true,...r,correo:s.correo,telefono:s.telefono,cedula:s.cedula});
 }catch(e){return out({ok:false,error:e instanceof Error?e.message:'No fue posible completar la solicitud.'},400);}
});
