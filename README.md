# 소진공·중진공 지원사업 공고 대시보드

소상공인시장진흥공단(소진공) **알림마당 › 사업공고**와 중소벤처기업진흥공단(중진공) **알림광장 › 공지사항**을
한 화면에 모아 출처·분야·지역·기간·검색식으로 거르고, 관심공고(★)와 메모를 관리하는 단일 HTML 대시보드.
[기업마당 대시보드](https://github.com/todayplus/bizinfo)와 같은 화면 구조다.

- 서비스: <https://todayplus.github.io/semas-kosmes/>

```
index.html              대시보드 본체 (단일 파일, 의존성 없음)
data/notices.json       수집 결과 — GitHub Actions가 하루 두 번 갱신
tools/collect.mjs       수집기 (소진공 / 한국 PC에서 돌리면 중진공까지)
.github/workflows/collect.yml   매일 06:17·13:17(KST) 수집 → data/notices.json 커밋
worker.js               Cloudflare Workers — 중진공 공지사항 수집 API
manifest.webmanifest · sw.js · icons/   앱 설치(PWA)
```

## 1. 동작 구조

```
[GitHub Actions] 하루 2회 ── 소진공 사업공고 112쪽 전부 ──▶ data/notices.json (커밋)
                                                                   │
[브라우저 index.html] ① localStorage의 마지막 데이터로 즉시 표시     │
                      ② data/notices.json 새로 받기 ◀──────────────┘
                      ③ 중진공: 워커 /kosmes/list (12시간마다) ──▶ [Cloudflare Worker] ──▶ kosmes.or.kr
                      ④ 새로 올라온 공고 NEW 배지 · ▲신규 ▼내려감 표시
```

### 왜 중진공만 워커인가
중진공 누리집은 **해외 IP 접속을 막는다.** GitHub Actions 서버(미국)에서 `www.kosmes.or.kr:443`에
TCP 연결 자체가 시간 초과로 끊긴다(2026-12-05 진단: DNS는 117.52.164.243으로 풀리지만 curl·node 모두
`Connection timed out`). 소진공은 같은 서버에서 정상 수집된다.
워커는 대시보드를 여는 사람과 가까운 Cloudflare 서버(한국에서 열면 서울)에서 중진공에 접속한다.

## 2. 수집 경로

### 소진공 — 알림마당 › 사업공고
```
GET https://www.semas.or.kr/web/board/webBoardList.kmdc?bCd=2001&pNm=BOA0121&page=N
```
- 한 쪽에 5건 고정(크기 지정 매개변수 없음 — pageSize·rows·pageUnit 등 모두 무시). 2026-12 기준 558건/112쪽.
- **진행중 공고가 뒤쪽 쪽에도 섞여 있다**(마감일 순이 아님 — 1년짜리 공고가 46쪽에도 있음) → 전 쪽을 읽는다(약 75초).
- 카드 구조: `<a class="aconbox" href="https://www.sbiz24.kr/#/pbanc/번호">` 안에
  `.cut_text1`(제목) · `.text.cut_text2`(요약) · `.date`(`신청 시작 ~ 종료`).
- 모든 공고가 **소상공인24**(sbiz24.kr) 공고로 연결된다. 공고문 전문·첨부·신청은 소상공인24에서.
- 마감 후 60일까지는 '마감됨'으로 남기고 그보다 오래된 공고는 버린다.

### 중진공 — 알림광장 › 공지사항
```
POST https://www.kosmes.or.kr/sh/nts/notice_list.json
  목록: nowPage=1&rowCount=500&param=proc=List&bKind=popluar&searchG=titleCon&activatedTab=01   (01 중진공 · 02 유관기관)
  상세: nowPage=1&param=proc=View&seqNo=6107163&searchG=titleCon
GET  https://www.kosmes.or.kr/fileDown2.do?name=<OD1_FL_MSK_TXT>&Rname=<파일명>&path=upload   (첨부, 인증 없이 200)
공고 원문: https://www.kosmes.or.kr/nsh/SH/NTS/SHNTS001F0.do?seqNo=<SLNO>
```
- 목록 `ds_infoList`: `SLNO`(번호) · `TITL_NM` · `CATG_CD`(자금지원·컨설팅·정보제공…) · `BADGE_CD`(중요·공고·공지) ·
  `REG_DTM`(사업시작일/게시일) · `VALI_DT`(사업종료일/게시종료일) · `OD1~3_FL_NM`(첨부 이름).
- **게시 중인 공고만** 내려온다(2026-12 기준 중진공 31건 + 유관기관 2건).
- 상세 `ds_infoMap.TTU_TXT`: 본문 HTML. 첨부 키는 `OD1~3_FL_MSK_TXT`.

## 3. 워커 API (worker.js)

| 경로 | 설명 |
|---|---|
| `/kosmes/list` | 게시 중인 공고 전건 + 본문·첨부. 캐시 6시간. `?fresh=1`이면 캐시 무시 |
| `/kosmes/detail?id=6107163` | 1건 본문·첨부. 캐시 24시간 |
| `/health` | 동작 확인(응답한 Cloudflare 데이터센터 `colo` 포함) |

- 무료 요금제의 하위 요청 한도(50) 안에서 목록 2회 + 상세 44건까지 한 번에 받는다.
  그보다 많으면 나머지는 `partial:1`로 보내고, 대시보드가 공고를 열 때 `/kosmes/detail`로 받는다.
- 중진공에 접속하지 못하면 `502 {"error":"failed","detail":"000 …"}` — 대시보드가 원인을 한글로 풀어 보여 준다.

### 배포
1. dash.cloudflare.com → Workers & Pages → Create → Worker (이름 예: `kosmes-feed`)
2. `worker.js` 전체를 붙여넣고 Deploy
3. 발급 주소(예: `https://kosmes-feed.내계정.workers.dev`)를 대시보드 **⚙ 중진공 연결**에 입력 → '연결 확인' → '저장 후 받기'

기업마당 워커와는 따로 두는 것을 권한다(캐시 주기와 요청 형태가 다름).

## 4. 화면 기능

- **필터**: 출처(소진공 사업공고·중진공 공지사항·중진공 유관기관) · 분야 · 중진공 분류 · 지역(+전국 공고 포함) · 기간
  - 칩 숫자는 '다른 줄 조건은 그대로, 이 줄만 풀었을 때' 건수. 0건 칩은 흐리게.
- **분야**(대시보드가 판정): 제목에서 먼저, 없으면 내용 앞 200자에서 아래 순서로 처음 맞는 것.
  자금·융자 › 수출·해외 › 재기·폐업 › 창업 › 디지털·스마트 › 판로·마케팅 › 교육 › 컨설팅 › 시장·상권 › 인력·고용 › 공모·행사 › 기타
- **지역**: 제목의 시도명, 또는 내용 첫머리의 'OO도내·OO 소재·관내' 표현만 본다(본문의 지역 나열은 무시). 없으면 '전국'.
- **검색식**: 기업마당 대시보드와 같다 — `+` 또는 · `*`(띄어쓰기) 그리고 · `!` 제외 · `( )` · `"구절"` · AND/OR/NOT.
  대상: 공고명·출처·분야·중진공 분류·내용·지역·첨부파일명. 띄어쓰기·대소문자 무시.
- **기간**: 소진공은 신청기간, 중진공은 사업(게시)기간 기준 D-day. 열 때마다 브라우저 날짜로 다시 계산.
- 통계 타일(소진공·중진공·7일 내 마감 등)을 누르면 그 조건으로 거른다. ▲신규 ▼내려감은 마지막 갱신 대비.
- 관심공고·메모(공고 ID 기준, 갱신과 무관하게 유지) · CSV 내려받기 · 관심공고 내보내기/가져오기 · 다크 모드.
- 앱 설치(PWA)·오프라인 열기·새 버전 안내 — 기업마당 대시보드와 같은 방식.
- 주소로 조건 지정: `?due=d7` · `?fav=1` · `?q=검색식` · `?src=중진공` · `?focus=q`

## 5. localStorage 키 (`sk-` 접두어)

| 키 | 내용 |
|---|---|
| `sk-feed` | 마지막으로 받은 data/notices.json |
| `sk-kfeed` | 마지막으로 받은 중진공 워커 응답 |
| `sk-cfg` | `{worker, auto, lastSync}` |
| `sk-detail` | 공고를 열 때 받은 중진공 상세 |
| `sk-new` / `sk-delta` | 마지막 갱신에서 새로 올라온 공고 / 증감 |
| `sk-fav` / `sk-memo` | 관심공고 / 메모 |
| `sk-state` / `sk-theme` | 필터·정렬 상태 / 테마 |

## 6. 진단

| 증상 | 원인 / 확인 |
|---|---|
| 소진공이 갱신되지 않음 | Actions 탭의 `collect-notices` 실행 기록 확인. 실패 시 `data/notices.json`의 `sources.semas.error` |
| "중진공 갱신 실패 … 000" | 워커가 중진공에 접속하지 못함. 워커 `/health`의 `colo`가 ICN(서울)인지 확인 — 해외 데이터센터에서 실행되면 차단될 수 있음 |
| 중진공 0건 | 중진공 목록 형식이 바뀌었을 수 있음 — `ds_infoList` 키 확인 |
| 소진공 0건 | 사업공고 카드 구조(`a.aconbox`)가 바뀌었을 수 있음 — `parseSemasPage()` 점검 |
| 예약 실행이 멈춤 | GitHub는 저장소 활동이 60일 없으면 예약 워크플로를 멈춘다 → Actions 탭에서 다시 켜기 |

### 한국 PC에서 직접 수집(선택)
```
node tools/collect.mjs        # 소진공 + 중진공을 모두 받아 data/notices.json 저장 (Node 20 이상)
```
Actions는 `SKIP=kosmes`로 중진공을 건너뛰고, 직접 받은 중진공 데이터는 다음 Actions 실행에서도 그대로 유지된다.

## 7. 개발 경과

- **2026-12-05 v1** — 소진공 사업공고(Actions, 하루 2회) + 중진공 공지사항(Cloudflare 워커) 통합 대시보드.
  기업마당 대시보드의 필터·검색식·관심·메모·CSV·PWA를 옮기고, 출처·분야·중진공 분류 필터를 새로 둠.
