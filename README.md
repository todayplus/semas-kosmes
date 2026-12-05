# 소진공·중진공 지원사업 공고 대시보드

소상공인시장진흥공단(소진공) **알림마당 › 사업공고**와 중소벤처기업진흥공단(중진공) **지원사업 공고**를
한 화면에 모아 출처·분야·지역·기간·검색식으로 거르고, 관심공고(★)와 메모를 관리하는 단일 HTML 대시보드.
[기업마당 대시보드](https://github.com/todayplus/bizinfo)와 같은 화면 구조다.

- 서비스: <https://todayplus.github.io/semas-kosmes/>

```
index.html              대시보드 — 비밀번호로 암호화된 배포본 (단일 파일, 의존성 없음)
tools/lock.mjs          잠금 빌드: 원본(index.plain.html) → 암호화된 index.html
data/notices.json       수집 결과 — GitHub Actions가 하루 두 번 갱신
tools/collect.mjs       수집기 (소진공 · 중진공-기업마당 경유 / 한국 PC에서 돌리면 중진공 공지사항까지)
.github/workflows/collect.yml   매일 06:17·13:17(KST) 수집 → data/notices.json 커밋
manifest.webmanifest · sw.js · icons/   앱 설치(PWA)
```

## 1. 동작 구조

```
[GitHub Actions] 하루 2회 ─┬─ 소진공 사업공고 112쪽 전부 ────────────────┐
                           └─ 기업마당 진행중 공고 엑셀 → 수행기관=중진공 ──┴─▶ data/notices.json (커밋)
                              + 공고별 상세(사업개요·신청방법·문의처)                    │
[브라우저 index.html] ① localStorage의 마지막 데이터로 즉시 표시                         │
                      ② data/notices.json 새로 받기 ◀────────────────────────────────────┘
                      ③ 출처별로 새로 올라온 공고 NEW 배지 · ▲신규 ▼내려감 표시
```
워커 같은 별도 서버가 없다. 데이터는 저장소의 JSON 하나이고, 화면은 같은 주소에서 받는다.

### 왜 중진공은 기업마당 경유인가
중진공 누리집(kosmes.or.kr)은 **해외 IP 접속을 막는다.** 2026-12-05 확인 결과:
- GitHub Actions 서버(미국): `www.kosmes.or.kr:443` TCP 연결 시간 초과(DNS는 117.52.164.243으로 정상). http(80)·digital.kosmes.or.kr도 같음.
- Cloudflare Worker(무료 요금제): 한국에서 호출해도 홍콩(HKG) 데이터센터에서 실행되어 `522` 연결 시간 초과.
- 같은 GitHub 서버에서 소진공·기업마당은 정상 접속.

그래서 기업마당 진행중 공고 중 **사업수행기관이 중소벤처기업진흥공단**인 공고를 가져온다(2026-12 기준 14건 —
정책자금·물류바우처·수출지원·인력 등 중진공 지원사업 공고). 중진공 누리집 '공지사항' 게시판의 일반 공지
(보안 수칙·성과 안내 등)는 빠진다.

## 1-1. 비밀번호 잠금

화면 코드(`<script data-lock>` 블록)를 암호화해 둔다. 저장소에는 해독할 수 없는 암호문만 있고
**비밀번호는 저장소 어디에도 없다**(빌드할 때 환경 변수로만 넣음). 기업마당·소상공인24 대시보드와 같은 방식·같은 비밀번호.

- 방식: gzip 압축 → AES-256-GCM, 키는 PBKDF2-SHA256 600,000회.
- 처음 열면 비밀번호 화면. **이 기기에서 기억하기**(기본 체크)면 해독 키를 `localStorage`의 `semas-kosmes.key`에 두고
  다음부터 바로 열린다. 체크를 끄면 그 탭(sessionStorage)에서만 유지. 머리말 **🔒 잠그기**로 키를 지우고 잠근다.
- 공고 데이터(`data/notices.json`)는 GitHub Actions가 매일 갱신하는 공개 공고라 잠그지 않는다.
- 비밀번호는 숫자 8자리라 지나가다 보는 사람은 막지만, 파일을 받아 마음먹고 대입하면 몇 시간 안에 풀릴 수 있다.
- 잠금 이전 커밋(평문 index.html)은 Git 기록에 남아 있다 — 원본을 잃어버렸을 때 여기서 되살린다.

**고칠 때 (원본은 저장소에 올리지 않음 — `.gitignore`의 `*.plain.html`)**

```
# 1) index.plain.html(원본)을 고친다 — 잠금 없이 브라우저에서 바로 열어 볼 수 있음
# 2) 암호화된 배포본을 만든다
BIZ_PW=비밀번호 node tools/lock.mjs index.plain.html index.html
# 3) index.html만 올린다
```

- 결과 파일이 이미 있으면 그 salt를 다시 써서, 비밀번호가 같으면 기기에 기억된 키가 계속 맞는다.
  비밀번호를 바꿀 때는 `--new-salt`를 붙인다(모든 기기에서 새 비밀번호를 한 번 입력).
- 원본의 표시: 본 스크립트는 `<script data-lock>`, 잠그기 버튼 자리는 머리말 버튼 줄의 `<!--LOCK-BUTTON-->`.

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

### 중진공 — 기업마당 경유
```
GET https://www.bizinfo.go.kr/sii/siia/selectSIIA200ExcelDownload.do?1=1&schEndAt=N     (진행중 공고 엑셀, 인증 없음)
GET https://www.bizinfo.go.kr/sii/siia/selectSIIA200Detail.do?pblancId=PBLN_…           (공고별 상세)
```
- 엑셀은 **스트리밍 ZIP**(로컬 헤더의 크기 0) → 중앙 디렉터리에서 위치·압축 크기를 읽어 `xl/worksheets/sheet1.xml`을 푼다.
  셀은 `inlineStr`(`<is><t>…</t></is>`). 열: 번호 / 소관부처 / 사업수행기관 / 지원분야 / 공고명 / 신청시작일자 / 신청종료일자 / 등록일자 / 공고상세URL.
- 상세: `<span class="s_title">라벨</span><div class="txt">…</div>` — 사업개요·사업신청 방법·사업신청 사이트·문의처.
- ⚠ 첨부파일 내려받기(`/cmm/fms/fileDown.do`)에 이제 `downloadToken`(JWT)이 붙는다. 토큰 없이 요청하면 **403**.
  그래서 첨부는 이름만 보여 주고 누르면 기업마당 공고 페이지로 연결한다.

### 중진공 공지사항 직접 수집(한국 IP에서만)
```
POST https://www.kosmes.or.kr/sh/nts/notice_list.json
  목록: nowPage=1&rowCount=500&param=proc=List&bKind=popluar&searchG=titleCon&activatedTab=01   (01 중진공 · 02 유관기관)
  상세: nowPage=1&param=proc=View&seqNo=6107163&searchG=titleCon   → ds_infoMap.TTU_TXT(본문)·OD1~3_FL_NM/_MSK_TXT(첨부)
GET  https://www.kosmes.or.kr/fileDown2.do?name=<MSK_TXT>&Rname=<파일명>&path=upload
```
- 게시 중인 공고만 내려온다(2026-12 기준 33건). Actions에서는 `SKIP=kosmes`로 건너뛴다.
- 한국 PC에서 `node tools/collect.mjs`(Node 20 이상)를 실행하면 함께 수집되고, 다음 Actions 실행에서도 그대로 유지된다.

## 4. 화면 기능

- **필터**: 출처(소진공 사업공고·중진공 지원사업(기업마당)·[중진공 공지사항·유관기관]) · 분야 · 중진공 분야(기업마당 지원분야) · 지역(+전국 공고 포함) · 기간
  - 칩 숫자는 '다른 줄 조건은 그대로, 이 줄만 풀었을 때' 건수. 0건 칩은 흐리게.
- **분야**(대시보드가 판정): 제목에서 먼저, 없으면 내용 앞 200자에서 아래 순서로 처음 맞는 것.
  자금·융자 › 수출·해외 › 재기·폐업 › 창업 › 디지털·스마트 › 판로·마케팅 › 교육 › 컨설팅 › 시장·상권 › 인력·고용 › 공모·행사 › 기타
- **지역**: 제목의 시도명, 또는 내용 첫머리의 'OO도내·OO 소재·관내' 표현만 본다(본문의 지역 나열은 무시). 없으면 '전국'.
- **검색식**: 기업마당 대시보드와 같다 — `+` 또는 · `*`(띄어쓰기) 그리고 · `!` 제외 · `( )` · `"구절"` · AND/OR/NOT.
  대상: 공고명·출처·분야·중진공 분야·수행기관·내용·신청방법·문의처·지역·첨부파일명. 띄어쓰기·대소문자 무시.
- **기간**: 신청기간 기준 D-day(중진공 공지사항만 사업·게시기간). 열 때마다 브라우저 날짜로 다시 계산.
- 통계 타일(소진공·중진공·7일 내 마감 등)을 누르면 그 조건으로 거른다. ▲신규 ▼내려감은 마지막 갱신 대비.
- 관심공고·메모(공고 ID 기준, 갱신과 무관하게 유지) · CSV 내려받기 · 관심공고 내보내기/가져오기 · 다크 모드.
- 앱 설치(PWA)·오프라인 열기·새 버전 안내 — 기업마당 대시보드와 같은 방식.
- 주소로 조건 지정: `?due=d7` · `?fav=1` · `?q=검색식` · `?src=중진공` · `?focus=q`

## 5. localStorage 키 (`sk-` 접두어)

| 키 | 내용 |
|---|---|
| `semas-kosmes.key` | 잠금 해독 키(기억하기 체크 시. 끄면 sessionStorage) — 🔒 잠그기로 삭제 |
| `sk-feed` | 마지막으로 받은 data/notices.json |
| `sk-new` / `sk-delta` | 출처별 마지막 갱신에서 새로 올라온 공고 / 증감 |
| `sk-fav` / `sk-memo` | 관심공고 / 메모 |
| `sk-state` / `sk-theme` | 필터·정렬 상태 / 테마 |

## 6. 진단

| 증상 | 원인 / 확인 |
|---|---|
| 갱신이 안 됨 | Actions 탭의 `collect-notices` 실행 기록 확인. 실패 원인은 `data/notices.json`의 `sources.<출처>.error` |
| 소진공 0건 | 사업공고 카드 구조(`a.aconbox`)가 바뀌었을 수 있음 — `parseSemasPage()` 점검 |
| 중진공 0건 | 기업마당 엑셀 열 순서 변경(수집기가 머리글을 확인하고 오류를 남김) 또는 진행중 중진공 공고 없음 |
| 중진공 사업개요가 비어 있음 | 기업마당 상세 페이지 라벨(`s_title`) 구조 변경 — `parseBizDetail()` 점검 |
| 예약 실행이 멈춤 | GitHub는 저장소 활동이 60일 없으면 예약 워크플로를 멈춘다 → Actions 탭에서 다시 켜기 |

## 7. 개발 경과

- **2026-12-05 v1** — 소진공 사업공고 + 중진공 지원사업(기업마당 경유) 통합 대시보드. GitHub Actions 하루 2회 수집.
  기업마당 대시보드의 필터·검색식·관심·메모·CSV·PWA를 옮기고, 출처·분야·중진공 분야 필터를 새로 둠.
  중진공 누리집 직접 수집은 해외 IP 차단(GitHub·Cloudflare 무료 워커 모두 접속 불가)으로 기업마당 경유로 바꿈.
- **2026-12-05 v1.1** — 비밀번호 잠금(기업마당 대시보드와 같은 방식·같은 비밀번호). 이 기기에서 기억하기·🔒 잠그기, `tools/lock.mjs`.
