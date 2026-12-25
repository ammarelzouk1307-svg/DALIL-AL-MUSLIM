const CACHE='dalil-muslim-v129';const CORE=['./','./index.html','./account.js','./quranlab-recitation.js?v=4','./activity-tracker.js?v=2','./manifest.webmanifest','./icon-192.png','./icon-v46.svg','./icon.svg','./quran-art.svg'];self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE)));self.skipWaiting()});self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))));self.clients.claim()});self.addEventListener('fetch',e=>{const requestUrl=new URL(e.request.url);if(e.request.method!=='GET'||requestUrl.origin!==self.location.origin||requestUrl.pathname.startsWith('/api/'))return;e.respondWith(fetch(e.request).then(r=>{if(r.ok){const copy=r.clone();caches.open(CACHE).then(c=>c.put(e.request,copy))}return r}).catch(async()=>await caches.match(e.request)|| (e.request.mode==='navigate'?caches.match('./index.html'):new Response('غير متاح دون اتصال',{status:503}))))});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{
  for(const client of list){if('focus'in client)return client.focus()}
  if(self.clients.openWindow)return self.clients.openWindow('./');
 }));
});
