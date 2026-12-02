const C = 'frychess-v156'; // V108: eski önbellek activate sırasında silinir
// Çevrimdışı açılış için şart olan çekirdek dosyalar: biri bile inmezse kurulum başarısız olur (yarım önbellek kalmasın)
const PIECES = ['wK','bK','wQ','bQ','wR','bR','wB','bB','wN','bN','wP','bP'].map(x => './pieces/' + x + '.svg');
const ENGINE_FILES = ['./stockfish-19-lite-single.js', './stockfish-19-lite-single.wasm'];
// V30: HEPSİ tek pakette (atomik). Biri bile inmezse kurulum başarısız olur, eski çalışan sürüm yerinde kalır
// ve tarayıcı sonraki açılışta kurulumu yeniden dener. Böylece "taşların yarısı var, Stockfish yok" durumu oluşmaz.
const CORE = ['./', './index.html', './style.css', './app.js', './config.js', './review.html', './variant-review.html', './variant-review.js', './variant-replay.js', './privacy.html', './review.js', './rektor-anlatim.js', './rektor-insights.js', './manifest.json', './og-image.png',
  './vendor/chess.js', './puzzles.js', './lessons-extra.js', './variants.js', './variant-rules.js', './variant-online.js', './online-row-order.js', './challenge-flow.js', './position-evaluation.js', './zar-dice.js', './icon-192.png', './icon-512.png', './icon-maskable.png', ...PIECES, ...ENGINE_FILES];
// Yerel kütüphane kopyaları (vendor-indir.sh ile oluşturulur). Yoksa sessizce atlanır, CDN yedeği kullanılır.
const VENDOR_FILES = []; // Supabase modülü pakette bulunmuyor; olmayan yerel dosyaya 404 isteği gönderme.
// app.js'in dışarıdan yüklediği kütüphaneler: çevrimdışı çalışsın diye önbelleğe alınır
const CDN = 'https://cdn.jsdelivr.net';
const CDN_FILES = [
  CDN + '/npm/chess.js@1.0.0/+esm',
  CDN + '/npm/@supabase/supabase-js@2.45.0/+esm'
];
// İnternet "var ama çalışmıyor" ise (captive portal, zayıf çekim) bu süreden sonra önbellekten aç
const NET_TIMEOUT = 4000;

// V30-6: Netlify gibi barındırıcılar /review.html -> /review gibi yönlendirme yaparsa, yönlendirilmiş (redirected) cevap sayfaya
// verilince Chrome ERR_FAILED verir. Bu yüzden yönlendirilmiş cevaplar temiz bir kopyaya çevrilir.
async function clean(r) {
  if (!r || !r.redirected) return r;
  return new Response(await r.blob(), {status: r.status, statusText: r.statusText, headers: r.headers});
}
const keep = (req, r) => {
  if (r && r.status === 200) { const x = r.clone(); clean(x).then(y => caches.open(C).then(c => c.put(req, y))).catch(() => {}); }
  return r;
};
async function getClean(u) { return clean(await fetch(u, {cache: 'reload'})); }

// jsDelivr +esm dosyaları başka modülleri de import eder (örn. supabase-js alt paketleri).
// Onları da önceden indirmezsek ilk açılışta internet kesilirse modül yüklenemez.
function esmDependencies(txt, baseUrl) {
  const out = new Set();
  const re = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(txt))) {
    const spec = m[1];
    if (!spec || spec.startsWith('node:')) continue;
    try {
      const url = spec.startsWith('/npm/') ? CDN + spec : new URL(spec, baseUrl).href;
      if (url.startsWith(CDN + '/npm/')) out.add(url);
    } catch {}
  }
  return [...out];
}
async function cacheEsm(c, url, seen) {
  if (seen.has(url) || seen.size >= 200) return;
  seen.add(url);
  try {
    let r = await c.match(url);
    if (!r) {
      r = await fetch(url);
      if (!r.ok) return;
      await c.put(url, r.clone());
    }
    const txt = await r.clone().text();
    await Promise.all(esmDependencies(txt, r.url || url).map(s => cacheEsm(c, s, seen)));
  } catch {}
}

// Eksik kalan her şeyi tamamlar (CDN kütüphaneleri + yerel vendor). Hem kurulumda hem sayfa isteyince çalışır.
async function fill(c) {
  const seen = new Set();
  await Promise.all(VENDOR_FILES.map(async u => {
    if (await c.match(u)) return;
    try { const r = await fetch(u, {cache: 'reload'}); if (r.ok && /javascript/.test(r.headers.get('content-type') || '')) await c.put(u, r); } catch {}
  }));
  await Promise.all(CDN_FILES.map(u => cacheEsm(c, u, seen)));
}
// Hâlâ eksik olan çekirdek/CDN dosyalarını döndürür (boş liste = tam çevrimdışı hazır)
async function missing(c) {
  const miss = [];
  for (const u of CORE) if (!(await c.match(u, {ignoreSearch: true}))) miss.push(u);
  // CDN modüllerinin yalnızca giriş dosyasını değil, import ettiği tüm alt modülleri de doğrula.
  const seen = new Set();
  async function inspect(url) {
    if (seen.has(url)) return;
    if (seen.size >= 200) { miss.push('CDN dependency scan limit reached'); return; }
    seen.add(url);
    const response = await c.match(url, {ignoreSearch: true});
    if (!response) { miss.push(url); return; }
    try {
      const txt = await response.clone().text();
      for (const dep of esmDependencies(txt, response.url || url)) await inspect(dep);
    } catch { miss.push(url); }
  }
  for (const url of CDN_FILES) await inspect(url);
  return [...new Set(miss)];
}

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(C);
    await Promise.all(CORE.map(async u => {
      const r = await getClean(u);
      if (!r || !r.ok) throw new Error('indirilemedi: ' + u);
      await c.put(u, r);
    }));
    await fill(c);
    await self.skipWaiting();
  })());
});

// Sayfa "ensure" derse eksikleri internet varken tamamlar ve durumu geri bildirir
self.addEventListener('message', e => {
  if (!e.data || e.data.type !== 'ensure') return;
  const src = e.source;
  e.waitUntil((async () => {
    const c = await caches.open(C);
    for (const u of CORE) if (!(await c.match(u, {ignoreSearch: true}))) { try { const r = await getClean(u); if (r.ok) await c.put(u, r); } catch {} }
    await fill(c);
    const miss = await missing(c);
    if (src) src.postMessage({type: 'offline-status', missing: miss});
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('frychess-') && x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim()));
});

// Uygulama kabuğu (html/js/css/görsel): önce önbellek, arka planda tazeleme. Sürüm değişince tüm paket yeniden kurulduğu için dosyalar tutarlı kalır;
// böylece internet yokken ya da "Wi-Fi var ama internet yok" iken uygulama beklemeden açılır.
async function shell(e, req) {
  // Extend the fetch event before the first await. Calling waitUntil after an
  // asynchronous cache lookup can be rejected once the event dispatch ends.
  const online = navigator.onLine !== false;
  const target = req.mode === 'navigate' ? new Request(req.url, {credentials: 'same-origin'}) : req;
  const net = online
    ? fetch(target).then(async r => (r.ok ? keep(req, await clean(r)) : r))
    : Promise.resolve(null);
  if (online) e.waitUntil(net.catch(() => {}));

  const hit = (await caches.match(req, {ignoreSearch: true})) || (req.mode === 'navigate' ? await caches.match('./index.html') : null);
  if (hit) return hit;

  // If this resource is not cached, give the network a short chance to answer.
  const quick = new Promise(resolve => setTimeout(() => resolve(null), NET_TIMEOUT));
  const response = await Promise.race([net.catch(() => null), quick]);
  if (response && response.ok) return response;

  if (req.mode === 'navigate' && new URL(req.url).pathname.endsWith('/review.html')) {
    const review = await caches.match('./review.html');
    if (review) return review;
  }
  if (req.mode === 'navigate') {
    const idx = await caches.match('./index.html');
    if (idx) return idx;
  }
  // Preserve the original behavior: if no cache entry exists, wait for the
  // in-flight request rather than returning an empty response after 4 seconds.
  return net.then(r => r || Response.error()).catch(() => Response.error());
}

self.addEventListener('fetch', e => {
  const req = e.request, u = new URL(req.url);
  if (req.method !== 'GET' || req.headers.has('range')) return;
  if (u.origin === CDN) { // sürümlü dosyalar değişmez: önce önbellek
    e.respondWith(caches.match(req, {ignoreVary: true}).then(hit => hit || fetch(req).then(r => keep(req, r))));
    return;
  }
  if (u.origin !== location.origin) return; // Supabase vb. asla önbelleğe alınmaz
  if (u.pathname.includes('/vendor/')) { // yerel kütüphaneler: önce önbellek
    e.respondWith(caches.match(req, {ignoreSearch: true}).then(h => h || fetch(req).then(r => (r.ok ? keep(req, r) : r))));
    return;
  }
  if (/\/(pieces\/[wb][KQRBNP]\.svg|icon-(192|512|maskable)\.png)$/.test(u.pathname) || /\/stockfish-19-lite-single\.(js|wasm)$/.test(u.pathname)) { // motor dosyaları: önce önbellek; yoksa indirip sakla
    e.respondWith(caches.match(req, {ignoreSearch: true}).then(h => h || fetch(req).then(r => keep(req, r))));
    return;
  }
  e.respondWith(shell(e, req));
});
