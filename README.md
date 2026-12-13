# DRAMA BOX

구글 드라이브에 모아 둔 **오디오 드라마**를 이어 듣고, 좋아하는 대사를 구간으로 저장하고, A↔B로 무한 반복하는 개인 보관함 PWA.

- 앱: <https://harumana.github.io/drama-box/>
- 설치: 아이폰 사파리에서 열고 **공유 → 홈 화면에 추가** (전체 화면 앱으로 실행돼요)

## 무엇을 할 수 있나요

**보관함**
- 최근 들은 작품을 위쪽 가로 카드로 — 멈춘 지점부터 바로 이어 듣기
- 작품·트랙 검색, 드라이브별 필터
- 작품 폴더 안의 파트(예: `유실 1부`, `유실 2부`, `유실 외전`)와 오디오 파일을 자연 정렬로 표시
- 작품 폴더에 표지 이미지가 있으면 자동으로 사용, 없으면 이름 기반 그라데이션 표지

**재생 화면**
- 수면 타이머 15/30/60분 또는 트랙 끝
- 반복 끔 / 전체 / 한 곡, 배속 0.8x–2.0x
- ±10·15·30·60초 건너뛰기 (설정에서 변경)
- 앨범아트 ON/OFF — 끄면 목록과 재생 화면의 표지를 숨겨요 (일코 모드)
- **A-B 구간**: `A 시작`·`B 끝`을 잡고 `반복 ON` → 그 구간만 무한 반복. `+ 구간 저장`으로 대사·메모와 함께 보관
- 트랙별로 저장한 구간 목록 — 탭 한 번으로 A로 이동해 A↔B 반복

**북마크**
- 작품별 접이식 목록, `19:58` 또는 `12:34 ~ 14:10` 타임스탬프와 메모
- 탭하면 바로 그 구간 재생

**드라이브**
- 여러 구글 계정을 **동시에** 연결 (계정마다 토큰·이메일을 따로 보관, `select_account`)
- 로그인 없이 **공개 폴더 + Google API 키**로도 연결
- 링크로 한 번에 추가: `?add=폴더ID&name=이름` (API 키 모드면 `&key=API키`)
- **공유 드라이브(Shared Drive)** 안의 폴더도 지원 — 모든 Drive 요청에 `supportsAllDrives=true`, 목록에는 `includeItemsFromAllDrives=true`를 붙여요

**설정**
- 테마: 시스템 설정 / 라이트 / 다크 (기본 시스템 설정)
- 건너뛰기 간격, 앨범아트 표시
- 백업·복원: 북마크·구간·재생 위치·설정·연결 정보를 JSON으로 내보내고 불러오기

## 개인정보

- 폴더 ID, API 키, 구글 액세스 토큰, 북마크와 재생 기록은 **이 기기의 localStorage에만** 저장됩니다. 서버가 없습니다.
- 구글 드라이브는 **읽기 전용**(`drive.readonly`) 권한만 요청합니다.
- 저장소에는 어떤 폴더 ID·키도 들어 있지 않습니다. 백업 JSON에도 토큰은 담기지 않습니다.
- 재생은 Service Worker가 `/_drive/<source>/<file>` 요청에 토큰을 붙여 Range를 그대로 중계합니다. 이 방식이 막히면 파일을 내려받아 재생하는 폴백이 동작합니다.

## 직접 호스팅하기

```bash
git clone https://github.com/harumana/drama-box.git
cd drama-box
python3 -m http.server 8765
# http://localhost:8765
```

정적 파일만으로 동작합니다(GitHub Pages, Netlify, Cloudflare Pages 등).
구글 로그인을 쓰려면 [Google Cloud Console](https://console.cloud.google.com/)에서 OAuth 클라이언트(웹)를 만들고
승인된 JavaScript 원본에 배포 도메인을 추가한 뒤, `js/drive.js`의 `DEFAULT_CLIENT_ID`를 바꿔 주세요.
공개 폴더 모드는 Drive API가 사용 설정된 프로젝트의 API 키만 있으면 됩니다.

## 구조

```
index.html            앱 껍데기 + 아이콘 스프라이트
css/app.css           라이트/다크 테마, 하단 탭바, 재생 화면
js/app.js             화면·라우팅·드라이브 스캔·설정
js/drive.js           다중 계정 OAuth(GIS) · API 키 · 스트리밍 URL
js/player.js          재생 엔진 (반복·배속·A-B·수면 타이머·위치 저장)
js/store.js           localStorage 상태와 백업
js/ui.js              공통 UI 조각 (시트·토스트·시간)
sw.js                 앱 껍데기 캐시 + 드라이브 Range 프록시
tools/                아이콘 생성, JS 문법 점검
```

## 단축키 같은 것

- 재생 화면에서 진행 바를 드래그하면 바로 이동
- `AB` 버튼은 A → B → 반복 ON 순서로 동작
- `북마크` 버튼은 지금 위치를 타임스탬프로 저장
