const db=window.supabase.createClient(CUPISSA_SUPABASE_URL,CUPISSA_SUPABASE_ANON_KEY,{auth:{storageKey:location.pathname.includes('/admin/')?'cupissa-credit-admin':'cupissa-credit-client',persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}});
const $=id=>document.getElementById(id);
const money=n=>new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:0}).format(n);
const norm=s=>String(s||'').trim().toLowerCase();
function show(msg,bad=false){$('status').textContent=msg;$('status').className=bad?'status error':'status';}
async function api(action,body={}){
 const {data:{session}}=await db.auth.getSession();
 if(!session)throw Error('Inicia sesión primero.');
 const res=await fetch(CUPISSA_SUPABASE_URL+'/functions/v1/credito-cupissa',{method:'POST',headers:{apikey:CUPISSA_SUPABASE_ANON_KEY,Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},body:JSON.stringify({action,...body})});
 const data=await res.json();if(!res.ok||!data.ok)throw Error(data.error||'No fue posible conectar con Cupissa.');return data;
}
async function otp(email,create){const {error}=await db.auth.signInWithOtp({email:norm(email),options:{shouldCreateUser:create,emailRedirectTo:location.origin+location.pathname}});if(error)throw error;}
async function verify(email,token){const {error}=await db.auth.verifyOtp({email:norm(email),token:String(token).trim(),type:'email'});if(error)throw error;}
function bindLogin(onSuccess,create){
 $('send').onclick=async()=>{const b=$('send');b.disabled=true;try{await otp($('login-email').value,create);$('code-section').hidden=false;show('Revisa tu correo e ingresa el código.');}catch(e){show(e.message,true);}finally{b.disabled=false;}};
 $('verify').onclick=async()=>{const b=$('verify');b.disabled=true;try{await verify($('login-email').value,$('code').value);await onSuccess();}catch(e){show(e.message,true);}finally{b.disabled=false;}};
}
function plan(monto,cupo,meses,freq){const inicial=Math.max(Math.ceil(monto/10),monto-Math.max(0,cupo));const financiado=monto-inicial;const cuotas=Math.min(financiado,meses*({MENSUAL:1,QUINCENAL:2,SEMANAL:4}[freq]||1));const cuota=cuotas?Math.floor(financiado/cuotas):0;return{inicial,financiado,cuotas,cuota,ultima:cuotas?financiado-cuota*(cuotas-1):0};}
