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
 *
 *  · 중진공 지원사업(기업마당 경유)  GET https://www.bizinfo.go.kr/sii/siia/selectSIIA200ExcelDownload.do?1=1&schEndAt=N
 *      기업마당 진행중 공고 엑셀에서 '사업수행기관'에 중소벤처기업진흥공단이 들어간 공고만 골라,
 *      공고마다 상세 페이지(사업개요·신청방법·문의처·신청사이트·첨부 이름)를 읽는다.
 *
 * ⚠ 중진공 누리집(kosmes.or.kr)은 해외 IP 접속을 막는다 — GitHub 서버(미국)·Cloudflare 무료 워커(홍콩) 모두
 *   TCP 연결 시간 초과. 그래서 Actions에서는 SKIP=kosmes 로 중진공 공지사항 직접 수집을 건너뛰고 기업마당 경유로 받는다.
 *   한국 PC에서 `node tools/collect.mjs`를 직접 실행하면 중진공 공지사항까지 함께 수집한다.
 */
import zlib from "node:zlib";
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
  const why = last && last.name === "AbortError" ? "응답 시간 초과"
    : [last && last.message, last && last.cause && (last.cause.code || last.cause.message)].filter(Boolean).join(" · ") || String(last);
  throw new Error(`${url.replace(/\?.*$/, "")} — ${why}`);
}

async function fetchBuf(url, tries = 3) {
  let last;
  for (let i = 1; i <= tries; i++) {
    try {
      const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 60000);
      const r = await fetch(url, { signal: ac.signal, headers: { "User-Agent": UA, "Accept-Language": "ko-KR,ko;q=0.9" } });
      clearTimeout(tm);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) { last = e; if (i < tries) await sleep(2000 * i); }
  }
  throw new Error(`${url.replace(/\?.*$/, "")} — ${(last && (last.cause && last.cause.code || last.message)) || last}`);
}

/* ---------- 중진공 지원사업 — 기업마당 경유 ---------- */
const BIZ = "https://www.bizinfo.go.kr";
/* 기업마당 엑셀은 '스트리밍 ZIP'(로컬 헤더의 크기가 0) → 끝의 중앙 디렉터리에서 위치·크기를 읽는다 */
export function unzipEntry(buf, want) {
  let e = buf.length - 22;
  while (e > 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e <= 0) throw new Error("ZIP 형식이 아님");
  const n = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), comp = buf.readUInt32LE(p + 20);
    const fl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + fl).toString("utf8");
    if (name === want) {
      const s = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
      const data = buf.slice(s, s + comp);
      return (method === 0 ? data : zlib.inflateRawSync(data)).toString("utf8");
    }
    p += 46 + fl + xl + cl;
  }
  throw new Error(want + " 없음");
}
/* sheet1.xml → 행 배열. 기업마당 엑셀은 inlineStr(<is><t>…</t></is>)을 쓴다 */
export function sheetRows(xml) {
  return (xml.match(/<row\b[\s\S]*?<\/row>/g) || [])
    .map(r => [...r.matchAll(/<c\b[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)].map(m => dec((m[1] || "").replace(/<[^>]+>/g, "")).trim()));
}
/* 상세: <span class="s_title">라벨</span><div class="txt">…</div> — 문의처는 <div class="txt" > 처럼 공백이 끼어 있다 */
export function parseBizDetail(html) {
  const block = label => {
    const m = html.match(new RegExp('<span class="s_title"[^>]*>\\s*' + label + '\\s*</span>\\s*<div class="txt"[^>]*>([\\s\\S]*?)</div>\\s*</li>'));
    return m ? m[1] : "";
  };
  const fileSeg = (html.match(/<div class="attached_file_list"[\s\S]*?<\/ul>/) || [""])[0];
  return {
    summary: clip(bodyText(block("사업개요")), 2500),
    method: txt(block("사업신청 방법")),
    contact: txt(block("문의처")),
    applyUrl: dec((block("사업신청 사이트").match(/href="(https?:[^"]+)"/) || [])[1] || ""),
    fileNames: [...fileSeg.matchAll(/class="file_name">([^<]+)</g)].map(m => dec(m[1]).trim()),
  };
}
const ymd = s => { const d = String(s || "").replace(/\D/g, ""); return d.length >= 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : ""; };
async function collectBizKosmes(prevMap) {
  const xml = unzipEntry(await fetchBuf(`${BIZ}/sii/siia/selectSIIA200ExcelDownload.do?1=1&schEndAt=N`), "xl/worksheets/sheet1.xml");
  const rows = sheetRows(xml);
  const head = rows[0] || [];
  if (head[2] !== "사업수행기관" || head[4] !== "공고명") throw new Error("기업마당 엑셀 열 구성이 바뀜: " + head.join("/"));
  const mine = rows.slice(1).filter(r => /중소벤처기업진흥공단|중진공/.test(r[2] || ""));
  const items = [];
  for (const r of mine) {
    const url = r[8] || "";
    const pid = (url.match(/pblancId=(PBLN_\d+)/) || [])[1];
    if (!pid) continue;
    const id = "B" + pid.replace(/^PBLN_0*/, "");
    const detailUrl = `${BIZ}/sii/siia/selectSIIA200Detail.do?pblancId=${pid}`;
    let d = null;
    try { await sleep(300); d = parseBizDetail(await fetchText(detailUrl)); }
    catch (e) { console.warn("기업마당 상세 실패", pid, e.message); }
    const prev = prevMap.get(id) || {};
    items.push({
      id, org: "중진공", board: "지원사업(기업마당)", title: txt(r[4]), cat: r[3] || "",
      dept: r[1] || "", agency: r[2] || "",
      start: ymd(r[5]), end: ymd(r[6]), reg: ymd(r[7]),
      summary: d ? d.summary : prev.summary || "", method: d ? d.method : prev.method || "",
      contact: d ? d.contact : prev.contact || "", applyUrl: d ? d.applyUrl : prev.applyUrl || "",
      /* 첨부는 기업마당이 내려받기 토큰을 요구(토큰 없이 403) → 이름만 두고 공고 페이지로 연결 */
      files: d ? d.fileNames.map(name => ({ name, url: detailUrl })) : prev.files || [],
      url: detailUrl, seq: +pid.replace(/\D/g, "") || 0,
    });
  }
  return { items, total: rows.length - 1 };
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
      cat: "",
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
        cat: x.CATG_CD || (d && d.CATEGORY) || "",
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
const SKIP = new Set(String(process.env.SKIP || "").split(",").filter(Boolean));   // 예: SKIP=kosmes
const SOURCES = [
  ["semas", "소진공", "사업공고", collectSemas],
  ["bizkosmes", "중진공", "지원사업(기업마당)", () => collectBizKosmes(prevMap)],
  ["kosmes", "중진공", null, () => collectKosmes(prevMap)],   // 중진공 공지사항(공지사항·유관기관) — 한국 IP에서만
];
const mineOf = (d, label, board) => d.org === label && (board ? d.board === board : d.board !== "지원사업(기업마당)");
for (const [key, label, board, fn] of SOURCES) {
  const t0 = Date.now();
  if (SKIP.has(key)) {
    const keep = (prev.items || []).filter(d => mineOf(d, label, board));
    parts.push(...keep);
    const ps = (prev.sources && prev.sources[key]) || {};
    sources[key] = { skipped: true, count: keep.length, ...(ps.ok ? { lastOk: ps.at } : ps.lastOk ? { lastOk: ps.lastOk } : {}) };
    console.log(`${label}: 건너뜀 — 직전 데이터 ${keep.length}건 유지`);
    continue;
  }
  try {
    const r = await fn();
    parts.push(...r.items);
    sources[key] = { ok: true, at: new Date().toISOString(), count: r.items.length, ...(r.total ? { boardTotal: r.total } : {}),
      ms: Date.now() - t0 };
    console.log(`${label} ${board || "공지사항"}: ${r.items.length}건 (${Date.now() - t0}ms)`);
  } catch (e) {
    const keep = (prev.items || []).filter(d => mineOf(d, label, board));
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
const okAll = Object.values(sources).every(s => s.ok || s.skipped);
console.log(`저장: ${items.length}건 (${okAll ? "전체 성공" : "일부 실패 — 직전 데이터 유지"})`);
if (!Object.values(sources).some(s => s.ok)) process.exit(1);   // 수집한 기관이 모두 실패하면 작업을 실패로 표시
