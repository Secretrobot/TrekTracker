/* A complete, same-origin app shell; no network dependencies. */
const CACHE = 'dual-command-v12';
const SHELL = ['./', './index.html', './styles.css', './app.js', './manifest.json', './icon.svg', './icon-192.png', './icon-512.png', './audio/Borgup.mp3', './audio/Borgdown.mp3', './audio/TNGup.mp3', './audio/TNGdown.mp3', './audio/Borgwin.mp3', './audio/TNGwin.mp3', './audio/hum.mp3'];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('dual-command-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
// Safari can request byte ranges for media, including during offline playback.
async function cachedRange(response, range) {
  const bytes = await response.arrayBuffer(), size = bytes.byteLength;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return new Response(null, {status:416,headers:{'Content-Range':`bytes */${size}`}});
  const start = match[1] ? Number(match[1]) : Math.max(0,size-Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]),size-1) : size-1;
  if (start >= size || start > end) return new Response(null, {status:416,headers:{'Content-Range':`bytes */${size}`}});
  return new Response(bytes.slice(start,end+1), {status:206,headers:{'Content-Type':'audio/mpeg','Accept-Ranges':'bytes','Content-Range':`bytes ${start}-${end}/${size}`,'Content-Length':String(end-start+1)}});
}
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const hit = await caches.match(event.request);
    if (hit) {
      const range = event.request.headers.get('Range');
      return range && url.pathname.endsWith('.mp3') ? cachedRange(hit,range) : hit;
    }
    try {return await fetch(event.request);}
    catch {return event.request.mode === 'navigate' ? caches.match('./index.html') : Response.error();}
  })());
});
