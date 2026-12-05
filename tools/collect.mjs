#!/usr/bin/env node
/* 소진공·중진공 지원사업 공고 수집기 — GitHub Actions에서 매일 실행
 *
 *   node tools/collect.mjs            → data/notices.json 갱신
 *
 * 수집 대상
 *  · 소진공 알림마당 › 사업공고  GET  /web/board/webBoardList.kmdc?bCd=2001&pNm=BOA0121&page=N
 *      한 페이지 5건 고정(크기 지정 매개변수 없음). 진행중 공고가 뒤쪽 페이지에도 섞여 있어 전 페이지를 읽는다.
 *      각 공고는 소상공인24(sbiz24.kr/#/pbanc/번호)로 연결된다.
 *  · 중진공 알림광장 › 공지사항  POST /sh/nts/notice_list.json
 *      목록: param=proc=List, activatedTab=01(중진공)·02(유관기관) — 게시 중인 공고만 내려온다.
 *      상세: param=proc=View&seqNo=번호 → ds_infoMap.TTU_TXT(본문 HTML)·첨부(OD1~3_FL_NM / _MSK_TXT)
 *      첨부: GET /fileDown2.do?name=<MSK_TXT>&Rname=<파일명>&path=upload
 *
 * 한 기관 수집이 실패하면 그 기관은 직전 데이터를 그대로 두고 sources.<기관>.error 에 원인을 남긴다.
 */
import fs from "node:fs";

const OUT = new URL("../data/notices.json", import.meta.url);
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const KEEP_ENDED_DAYS = 60;          // 마감 후 이 기간까지는 '마감됨'으로 남겨 둠
const SEMAS = "https://www.semas.or.kr";
const KOSMES = "https://www.kosmes.or.kr";

const TODAY = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);   // 한국 날짜
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 공통 ---------- */
const dec = s => String(s || "")
  .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&#0*39;|&apos;/g, "'").replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&");
const txt = s => dec(String(s || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
/* 본문 HTML → 줄바꿈을 살린 글 */
const bodyText = s => dec(String(s || "")
  .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h\d)>/gi, "\n").replace(/<[^>]+>/g, " "))
  .replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + "…" : s);

async function fetchText(url, init = {}, tries = 3) {
  let last;
  for (let i = 1; i <= tries; i++) {
    try {
      const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 30000);
      const r = await fetch(url, { ...init, signal: ac.signal,
        headers: { "User-Agent": UA, "Accept-Language": "ko-KR,ko;q=0.9", ...(init.headers || {}) } });
      clearTimeout(tm);
      const t = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return t;
    } catch (e) {
      last = e;
      if (i < tries) await sleep(1500 * i);
    }
  }
  throw new Error(`${url.replace(/\?.*$/, "")} — ${last && last.name === "AbortError" ? "응답 시간 초과" : (last && last.message) || last}`);
}

/* ---------- 분야·지역 판정 ---------- */
/* 제목에서 먼저 찾고, 없으면 요약 앞부분에서 찾는다. 순서가 우선순위다. */
const FIELDS = [
  ["자금·융자", /정책자금|융자|자금|보증|대출|이차보전|금리/],
  ["수출·해외", /수출|해외|글로벌|바이어|무역|국제/],
  ["재기·폐업", /재기|폐업|희망리턴|재창업|채무|사업정리/],
  ["창업", /창업|사관학교|스타트업|예비창업/],
  ["디지털·스마트", /스마트|디지털|AI|인공지능|키오스크|기술보급|자동화|데이터/],
  ["판로·마케팅", /판로|마케팅|온라인|라이브|입점|플랫폼|홍보|박람회|전시|기획전|홈쇼핑|쇼핑/],
  ["교육", /교육|아카데미|과정|수강|강의|연수|세미나/],
  ["컨설팅", /컨설팅|멘토|진단|코칭|상담|자문/],
  ["시장·상권", /시장|상권|상점가|골목|전통|온누리|청년몰/],
  ["인력·고용", /인력|채용|고용|일자리|인건비|보험료|출산|육아/],
  ["공모·행사", /공모|경진|대회|설명회|행사|우수사례|포상/],
];
export function fieldOf(title, summary) {
  for (const src of [title, String(summary || "").slice(0, 200)])
    for (const [f, re] of FIELDS) if (re.test(src)) return f;
  return "기타";
}
const REGIONS = [
  ["서울", /서울/], ["부산", /부산/], ["대구", /대구/], ["인천", /인천/], ["광주", /광주(?!시청)/], ["대전", /대전/],
  ["울산", /울산/], ["세종", /세종(?!대)/], ["경기", /경기(?!침체|회복|둔화|부진|동향|악화|변동)|경기도/], ["강원", /강원/],
  ["충북", /충북|충청북도/], ["충남", /충남|충청남도/], ["전북", /전북|전라북도/], ["전남", /전남|전라남도/],
  ["경북", /경북|경상북도/], ["경남", /경남|경상남도/], ["제주", /제주/],
];
/* 제목의 지역명, 또는 요약 첫머리의 'OO도내·OO 지역 소재' 같은 표현만 지역으로 본다(본문에 흔히 나오는 지역 나열은 무시) */
export function regionsOf(title, summary) {
  const out = new Set();
  for (const [r, re] of REGIONS) if (re.test(title)) out.add(r);
  if (!out.size) {
    const head = String(summary || "").slice(0, 160);
    for (const [r, re] of REGIONS) {
      const m = head.match(new RegExp("(" + re.source + ")[^\\s]{0,4}(도내|시내|지역 소재|소재|관내)"));
      if (m) out.add(r);
    }
  }
  return [...out];
}

/* ---------- 소진공 사업공고 ---------- */
export function parseSemasPage(html) {
  const items = html.split(/<a\s+class="aconbox"/).slice(1).map(seg => {
    const end = seg.indexOf("</a>");
    const body = end >= 0 ? seg.slice(0, end) : seg;
    const href = dec((body.match(/href="([^"]*)"/) || [])[1] || "");
    const title = txt((body.match(/class="cut_text1"[^>]*>([\s\S]*?)<\/div>/) || [])[1]);
    const summary = txt((body.match(/class="text cut_text2"[^>]*>([\s\S]*?)<\/li>/) || [])[1]);
    const date = txt((body.match(/class="date"[^>]*>([\s\S]*?)<\/div>/) || [])[1]);
    const dm = date.match(/(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})?/);
    return { href, title, summary, start: dm ? dm[1] : "", end: dm ? dm[2] || "" : "" };
  });
  const pages = +((html.match(/\[\s*\d+\s*\/\s*(\d+)\s*페이지\s*\]/) || [])[1] || 0);
  const total = +(((txt(html).match(/전체\s*([\d,]+)\s*건/) || [])[1] || "0").replace(/,/g, ""));
  return { items, pages, total };
}
async function collectSemas() {
  const url = p => `${SEMAS}/web/board/webBoardList.kmdc?bCd=2001&pNm=BOA0121&page=${p}`;
  const first = parseSemasPage(await fetchText(url(1)));
  if (!first.items.length) throw new Error("1쪽에서 공고를 찾지 못함 — 화면 구조가 바뀌었을 수 있음");
  let raw = first.items.slice();
  for (let p = 2; p <= first.pages; p++) {
    await sleep(250);
    raw = raw.concat(parseSemasPage(await fetchText(url(p))).items);
  }
  const seen = new Set(), items = [];
  for (const r of raw) {
    const no = (r.href.match(/pbanc\/(\d+)/) || [])[1];
    const id = no ? "S" + no : "S-" + Buffer.from(r.title).toString("base64url").slice(0, 24);
    if (seen.has(id) || !r.title) continue;
    seen.add(id);
    items.push({
      id, org: "소진공", board: "사업공고", title: r.title,
      field: fieldOf(r.title, r.summary), regions: regionsOf(r.title, r.summary), cat: "",
      start: r.start, end: r.end, reg: r.start, summary: clip(r.summary, 900),
      url: r.href || url(1), files: [], seq: no ? +no : 0,
    });
  }
  return { items, total: first.total, pages: first.pages };
}

/* ---------- 중진공 공지사항 ---------- */
const kpost = async body => {
  const t = await fetchText(`${KOSMES}/sh/nts/notice_list.json`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8", "X-Requested-With": "XMLHttpRequest",
      Referer: `${KOSMES}/nsh/SH/NTS/SHNTS001M0.do`, Accept: "application/json, text/javascript, */*; q=0.01" },
    body: new URLSearchParams(body).toString(),
  });
  try { return JSON.parse(t); } catch { throw new Error("JSON이 아닌 응답: " + txt(t).slice(0, 80)); }
};
const kfile = (msk, name) => `${KOSMES}/fileDown2.do?name=${encodeURIComponent(msk)}&Rname=${encodeURIComponent(name)}&path=upload`;
async function collectKosmes(prevMap) {
  const items = [];
  for (const [tab, board] of [["01", "공지사항"], ["02", "유관기관"]]) {
    const j = await kpost({ nowPage: 1, pageCount: 10, rowCount: 500, param: "proc=List", bKind: "popluar",
      searchG: "titleCon", activatedTab: tab });
    const list = j.ds_infoList;
    if (!Array.isArray(list)) throw new Error(`목록 형식이 다름(tab ${tab}) — 키: ${Object.keys(j).join(",")}`);
    for (const x of list) {
      const id = "K" + x.SLNO;
      let d = null;
      try { await sleep(200); d = (await kpost({ nowPage: 1, param: "proc=View&seqNo=" + x.SLNO, searchG: "titleCon" })).ds_infoMap; }
      catch (e) { console.warn("중진공 상세 실패", x.SLNO, e.message); }
      const prev = prevMap.get(id);
      const summary = d ? clip(bodyText(d.TTU_TXT), 2500) : (prev && prev.summary) || "";
      const files = d ? [1, 2, 3].filter(i => d[`OD${i}_FL_NM`] && d[`OD${i}_FL_MSK_TXT`])
        .map(i => ({ name: d[`OD${i}_FL_NM`], url: kfile(d[`OD${i}_FL_MSK_TXT`], d[`OD${i}_FL_NM`]) }))
        : (prev && prev.files) || [];
      const title = txt(x.TITL_NM);
      items.push({
        id, org: "중진공", board, title,
        field: fieldOf(title, summary), regions: regionsOf(title, summary), cat: x.CATG_CD || (d && d.CATEGORY) || "",
        badge: x.BADGE_CD || "",
        start: String(x.REG_DTM || "").slice(0, 10), end: String(x.VALI_DT || "").slice(0, 10),
        reg: String(x.REG_DTM || "").slice(0, 10), summary,
        url: `${KOSMES}/nsh/SH/NTS/SHNTS001F0.do?seqNo=${x.SLNO}`, files, seq: +x.SLNO || 0,
      });
    }
  }
  return { items };
}

/* ---------- 합치기 ---------- */
const prev = (() => { try { return JSON.parse(fs.readFileSync(OUT, "utf8")); } catch { return { items: [], sources: {} }; } })();
const prevMap = new Map((prev.items || []).map(d => [d.id, d]));
const sources = {};
const parts = [];
for (const [key, label, fn] of [["semas", "소진공", collectSemas], ["kosmes", "중진공", () => collectKosmes(prevMap)]]) {
  const t0 = Date.now();
  try {
    const r = await fn();
    parts.push(...r.items);
    sources[key] = { ok: true, at: new Date().toISOString(), count: r.items.length, ...(r.total ? { boardTotal: r.total } : {}),
      ms: Date.now() - t0 };
    console.log(`${label}: ${r.items.length}건 (${Date.now() - t0}ms)`);
  } catch (e) {
    const keep = (prev.items || []).filter(d => d.org === label);
    parts.push(...keep);
    sources[key] = { ok: false, at: new Date().toISOString(), error: String(e.message || e), count: keep.length,
      lastOk: (prev.sources && prev.sources[key] && (prev.sources[key].ok ? prev.sources[key].at : prev.sources[key].lastOk)) || "" };
    console.error(`${label} 수집 실패 — 직전 데이터 ${keep.length}건 유지:`, e.message || e);
  }
}
const cut = addDays(TODAY, -KEEP_ENDED_DAYS);
const items = parts
  .filter(d => !d.end || d.end >= cut || d.org === "중진공")   // 중진공 목록은 게시 중인 공고만 내려오므로 모두 유지
  .map(d => ({ ...d, first: (prevMap.get(d.id) && prevMap.get(d.id).first) || TODAY }));

if (!items.length) { console.error("수집 0건 — 기존 파일을 덮어쓰지 않습니다"); process.exit(1); }
const out = { updatedAt: new Date().toISOString(), date: TODAY, count: items.length, sources, items };
fs.mkdirSync(new URL("../data/", import.meta.url), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out));
const okAll = Object.values(sources).every(s => s.ok);
console.log(`저장: ${items.length}건 (${okAll ? "전체 성공" : "일부 실패 — 직전 데이터 유지"})`);
if (!Object.values(sources).some(s => s.ok)) process.exit(1);   // 두 기관 모두 실패하면 작업을 실패로 표시
