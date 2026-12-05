/* 소진공·중진공 공고 대시보드 — 서비스 워커
   · 페이지(index.html): 저장본을 바로 보여 주고 뒤에서 새 버전을 받아 둠(stale-while-revalidate).
     받은 파일 내용(SHA-256)이 저장본과 다를 때만 '새 버전' 안내를 보냄 → 새로고침하면 반영.
   · 아이콘·매니페스트: 저장본 우선.
   · data/notices.json: 건드리지 않음 — 페이지가 항상 새로 받고, 오프라인이면 localStorage의 마지막 데이터로 동작.
   · 다른 도메인(중진공 워커·소상공인24·첨부파일): 건드리지 않음. */
const CACHE = "sk-app-v1";
const PAGE = "./";
const CORE = [PAGE, "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png",
  "icons/maskable-512.png", "icons/apple-touch-icon.png", "icons/favicon-32.png"];
let fresh = false;

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith("sk-app-") && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const hash = async r => new Uint8Array(await crypto.subtle.digest("SHA-256", await r.clone().arrayBuffer())).join(",");
async function tell() {
  fresh = true;
  const cs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  cs.forEach(c => c.postMessage({ type: "html-updated" }));
}
self.addEventListener("message", e => {
  if (e.data && e.data.type === "ask" && fresh && e.source) { fresh = false; e.source.postMessage({ type: "html-updated" }); }
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const scope = new URL(self.registration.scope);
  if (url.pathname.startsWith(scope.pathname + "data/")) return;   // 공고 데이터는 항상 네트워크로
  const isPage = req.mode === "navigate" || url.pathname === scope.pathname || url.pathname === scope.pathname + "index.html";

  if (isPage) {
    e.respondWith((async () => {
      fresh = false;
      const c = await caches.open(CACHE);
      const hit = await c.match(PAGE);
      const net = fetch(PAGE, { cache: "no-cache" }).then(async r => {
        if (r.ok) {
          const prev = await c.match(PAGE);
          let changed = false;
          try { changed = !!prev && (await hash(prev)) !== (await hash(r)); } catch (_) {}
          await c.put(PAGE, r.clone());
          if (changed) await tell();
        }
        return r;
      });
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      try { return await net; }
      catch (_) {
        return new Response("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>" +
          "<p style='font:15px sans-serif;padding:24px'>오프라인입니다. 인터넷에 연결한 뒤 다시 열어 주세요.</p>",
          { headers: { "Content-Type": "text/html; charset=utf-8" } });
      }
    })());
    return;
  }
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
    if (r.ok && r.type === "basic") { const cp = r.clone(); caches.open(CACHE).then(c => c.put(req, cp)); }
    return r;
  })));
});
