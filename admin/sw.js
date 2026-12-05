self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
// Exclusivamente en línea; nunca cachear datos de clientes, tokens o solicitudes.
self.addEventListener('fetch',()=>{});
