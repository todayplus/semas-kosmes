/* 중진공 공지사항 수집 워커 — Cloudflare Workers
 *
 * 중진공 누리집은 해외 IP 접속을 막아 GitHub Actions(미국 서버)에서는 수집할 수 없습니다.
 * 이 워커는 대시보드를 여는 사람과 가까운 Cloudflare 서버(한국에서 열면 서울)에서 중진공에 접속합니다.
 *
 *   GET /kosmes/list            게시 중인 공고(중진공·유관기관 탭) + 본문·첨부 — 캐시 6시간
 *   GET /kosmes/list?fresh=1    캐시를 건너뛰고 새로 수집
 *   GET /kosmes/detail?id=6107163   공고 1건 본문·첨부 — 캐시 24시간
 *   GET /health                 워커 동작 확인
 *
 * 배포: dash.cloudflare.com → Workers & Pages → Create → Worker → 이 파일 내용을 붙여넣고 Deploy
 */
const KOSMES = "https://www.kosmes.or.kr";
const LIST_TTL = 6 * 3600, DETAIL_TTL = 24 * 3600;
const MAX_DETAIL = 44;   // 무료 요금제 하위 요청 한도(50) 안에서: 목록 2 + 상세 44
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" };
const json = (obj, status = 200, maxAge = 0) => new Response(JSON.stringify(obj), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", ...CORS,
    "Cache-Control": maxAge ? `public, max-age=${maxAge}` : "no-store" } });

const dec = s => String(s || "")
  .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&#0*39;|&apos;/g, "'").replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&");
const txt = s => dec(String(s || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const bodyText = s => dec(String(s || "")
  .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h\d)>/gi, "\n").replace(/<[^>]+>/g, " "))
  .replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + "…" : s);

class Upstream extends Error {}
async function kpost(body) {
  let r;
  try {
    r = await fetch(`${KOSMES}/sh/nts/notice_list.json`, {
      method: "POST",
      headers: { "User-Agent": UA, "Accept-Language": "ko-KR,ko;q=0.9", "X-Requested-With": "XMLHttpRequest",
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8", Accept: "application/json, text/javascript, */*; q=0.01",
        Referer: `${KOSMES}/nsh/SH/NTS/SHNTS001M0.do` },
      body: new URLSearchParams(body).toString(),
    });
  } catch (e) { throw new Upstream("000 " + (e && e.message || e)); }
  const t = await r.text();
  if (!r.ok) throw new Upstream(`${r.status} 중진공 응답 오류`);
  try { return JSON.parse(t); } catch { throw new Upstream(`${r.status} JSON이 아닌 응답: ${txt(t).slice(0, 60)}`); }
}
const kfile = (msk, name) => `${KOSMES}/fileDown2.do?name=${encodeURIComponent(msk)}&Rname=${encodeURIComponent(name)}&path=upload`;
const detailOf = d => ({
  summary: clip(bodyText(d.TTU_TXT), 2500),
  files: [1, 2, 3].filter(i => d[`OD${i}_FL_NM`] && d[`OD${i}_FL_MSK_TXT`])
    .map(i => ({ name: d[`OD${i}_FL_NM`], url: kfile(d[`OD${i}_FL_MSK_TXT`], d[`OD${i}_FL_NM`]) })),
});
async function getDetail(seq) {
  const j = await kpost({ nowPage: 1, param: "proc=View&seqNo=" + seq, searchG: "titleCon" });
  if (!j.ds_infoMap) throw new Upstream("200 상세 형식이 다름");
  return detailOf(j.ds_infoMap);
}
/* 동시에 여러 건을 받되 한 번에 6건까지만 */
async function pool(list, n, fn) {
  const out = new Array(list.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const k = i++; try { out[k] = await fn(list[k]); } catch (e) { out[k] = null; } }
  }));
  return out;
}

async function collect() {
  const rows = [];
  for (const [tab, board] of [["01", "공지사항"], ["02", "유관기관"]]) {
    const j = await kpost({ nowPage: 1, pageCount: 10, rowCount: 500, param: "proc=List", bKind: "popluar",
      searchG: "titleCon", activatedTab: tab });
    if (!Array.isArray(j.ds_infoList)) throw new Upstream("200 목록 형식이 다름");
    j.ds_infoList.forEach(x => rows.push({ x, board }));
  }
  const det = await pool(rows.slice(0, MAX_DETAIL), 6, r => getDetail(r.x.SLNO));
  const items = rows.map(({ x, board }, i) => {
    const d = det[i];
    return {
      id: "K" + x.SLNO, org: "중진공", board, title: txt(x.TITL_NM), cat: x.CATG_CD || "", badge: x.BADGE_CD || "",
      start: String(x.REG_DTM || "").slice(0, 10), end: String(x.VALI_DT || "").slice(0, 10),
      reg: String(x.REG_DTM || "").slice(0, 10), summary: d ? d.summary : "", files: d ? d.files : [],
      url: `${KOSMES}/nsh/SH/NTS/SHNTS001F0.do?seqNo=${x.SLNO}`, seq: +x.SLNO || 0, ...(d ? {} : { partial: 1 }),
    };
  });
  return { updatedAt: new Date().toISOString(), count: items.length, items };
}

async function cached(request, ctx, key, ttl, make) {
  const cache = caches.default, ck = new Request("https://cache.local/" + key);
  const fresh = new URL(request.url).searchParams.has("fresh");
  if (!fresh) { const hit = await cache.match(ck); if (hit) { const r = new Response(hit.body, hit); r.headers.set("X-Cache", "HIT"); return r; } }
  const res = json(await make(), 200, ttl);
  ctx.waitUntil(cache.put(ck, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    try {
      if (url.pathname === "/kosmes/list") return await cached(request, ctx, "list", LIST_TTL, collect);
      if (url.pathname === "/kosmes/detail") {
        const id = (url.searchParams.get("id") || "").replace(/^K/, "");
        if (!/^\d+$/.test(id)) return json({ error: "bad_request", detail: "id 는 숫자(seqNo)" }, 400);
        return await cached(request, ctx, "detail-" + id, DETAIL_TTL, async () => ({ id: "K" + id, ...(await getDetail(id)) }));
      }
      if (url.pathname === "/health" || url.pathname === "/")
        return json({ ok: true, service: "kosmes-feed", routes: ["/kosmes/list", "/kosmes/detail?id=", "/health"],
          colo: request.cf && request.cf.colo });
      return json({ error: "not_found" }, 404);
    } catch (e) {
      return json({ error: "failed", detail: String(e && e.message || e), colo: request.cf && request.cf.colo }, 502);
    }
  },
};
