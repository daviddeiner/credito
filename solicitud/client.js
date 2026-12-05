const token=location.hash.slice(1)||sessionStorage.getItem('cupissa-credit-invite')||'';
if(/^[a-f0-9]{64}$/.test(token))sessionStorage.setItem('cupissa-credit-invite',token);
let offer, result;
function render(){
 if(!offer)return;
 const p=result;if(!p)return;
 const rows=[['Monto de la compra',money(offer.monto)],['Cuota inicial',money(p.inicial)],['Saldo a financiar',money(p.financiado)],['Número de cuotas',p.cuotas],['Valor de cada cuota',money(p.cuota)],['Última cuota',money(p.ultima)]];
 $('metrics').replaceChildren(...rows.map(([label,value])=>{const d=document.createElement('div');d.className='metric';const s=document.createElement('small'),b=document.createElement('strong');s.textContent=label;b.textContent=value;d.append(s,b);return d;}));
 $('note').textContent=p.financiado===0?'Tu cupo no permite financiar esta compra. El valor completo se pagaría de contado.':p.inicial>Math.ceil(offer.monto/10)?'Tu cupo cubre hasta '+money(offer.cupo)+'. El excedente de la compra se incluye en la cuota inicial de '+money(p.inicial)+'.':'Tu cuota inicial corresponde al 10% del monto de compra.';
 $('formalize').disabled=p.financiado===0;$('formalize').textContent=p.financiado===0?'No hay saldo para financiar':'Formalizar crédito mediante WhatsApp';
}
async function enter(){if(!/^[a-f0-9]{64}$/.test(token))throw Error('Abre el enlace privado que recibiste por correo.');offer=await api('view',{token});$('login').hidden=true;$('work').hidden=false;$('cupo').textContent=money(offer.cupo);$('nombres').value=offer.nombres||'';$('apellidos').value=offer.apellidos||'';$('meses').replaceChildren(...Array.from({length:offer.meses_max},(_,i)=>new Option((i+1)+(i?' meses':' mes'),i+1)));$('meses').value=offer.meses_max;show('');}
bindLogin(enter,true);
if(!/^[a-f0-9]{64}$/.test(token)){$('send').disabled=true;show('Este enlace es inválido. Solicita una invitación a CUPISSA.',true);}
db.auth.getSession().then(async({data})=>{if(data.session)try{await enter();}catch(e){await db.auth.signOut();show(e.message,true);}});
$('logout').onclick=async()=>{await db.auth.signOut();location.reload();};
function invalidate(){result=null;$('quote').hidden=true;$('balance').hidden=true;}
for(const id of ['meses','frecuencia','nombres','apellidos'])$(id).addEventListener('input',invalidate);
async function calculate(){const r=await api('formalize',{token,nombres:$('nombres').value,apellidos:$('apellidos').value,meses:Number($('meses').value),frecuencia:$('frecuencia').value});result=r;offer.cupo=r.cupo;$('cupo').textContent=money(r.cupo);$('balance').hidden=false;$('quote').hidden=false;render();return r;}
$('form').onsubmit=async e=>{e.preventDefault();const b=$('calculate');b.disabled=true;try{await calculate();show('Tu cotización está lista.');$('quote').scrollIntoView({behavior:'smooth'});}catch(e){invalidate();show(e.message,true);}finally{b.disabled=false;}};
$('formalize').onclick=async()=>{if(!$('form').reportValidity()||!result)return;const b=$('formalize');b.disabled=true;try{const r=await calculate();
 if(!r.financiado){show('El cupo no permite financiar la compra.',true);return;}
 const msg=['Hola CUPISSA, deseo formalizar mi Crédito Cupissa.','Referencia: '+r.referencia,'Nombre: '+r.nombres+' '+r.apellidos,'Correo: '+r.correo,'Teléfono: '+r.telefono,'Cédula: '+r.cedula,'Monto de compra: '+money(r.monto),'Cupo disponible: '+money(r.cupo),'Cuota inicial: '+money(r.inicial),'Saldo a financiar: '+money(r.financiado),'Plazo: '+r.meses+' meses','Frecuencia: '+r.frecuencia,'Número de cuotas: '+r.cuotas,'Valor de cuota: '+money(r.cuota),'Última cuota: '+money(r.ultima)].join('\n');
 show('Cotización registrada. Se abrirá WhatsApp para enviarla a CUPISSA.');
 location.href='https://wa.me/573147671380?text='+encodeURIComponent(msg);
 }catch(e){show(e.message,true);}finally{if(result)render();}};
