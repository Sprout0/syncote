# Syncote

**Local-First Cross-Platform PDF Handwriting & Digital Diary PWA**  
아이패드(Apple Pencil), 갤럭시탭/안드로이드(S Pen), PC를 모두 아우르는 로컬 우선 PDF 필기 및 디지털 다이어리 웹앱입니다.

**바로 써보기**: https://sprout0.github.io/syncote/

---

## 주요 기능 (Milestone 1)

- **로컬 우선(Local-First) PWA 저장소**: 별도 서버 없이 브라우저 IndexedDB(`Dexie`)에 즉시 저장되며 오프라인에서도 동작합니다.
- **폴더 · 즐겨찾기 · 태그 라이브러리**: 노트북/PDF 관리, 표지 미리보기, **대표 다이어리 지정 → 오늘 날짜 페이지 원탭 바로 열기** 지원.
- **PDF 뷰어 & 하이퍼링크 지원**:
  - 노트북별 **세로 연속 스크롤 / 가로 1페이지 / 양면 펼침** 전환
  - **읽기 전용 모드**: PDF 내부 하이퍼링크 원탭 이동 (`이전 페이지` 복귀 버튼 제공)
  - **일반 필기 모드**: 실수로 눌리지 않도록 **길게 누르기(Long-Press ≥ 420ms)** 로만 하이퍼링크 이동
- **저지연 2-레이어 잉크 엔진**:
  - `perfect-freehand` + `getCoalescedEvents()` + 2-레이어 캔버스
  - **만년필 · 볼펜 · 브러시 · 형광펜**(블렌딩 & 직선 스냅), **획/부분 지우개**(형광펜만 지우기 옵션), **즐겨찾기 펜 바**
  - **팜 리젝션(펜 전용 모드)** 토글, **S펜 측면 버튼 지우개**, **두 손가락 탭 Undo / 세 손가락 탭 Redo / 핀치 줌**
- **문구류 & 다크모드 UX**:
  - 라이트 / 다크 테마 + **PDF 야간 반전 모드**(내보내기 원본 유지)
  - **상단 / 좌측 / 우측 툴바 도킹 전환**
  - 페이지 서랍(순서 이동, 90° 회전, 복제, 삭제, 북마크, PDF 목차, **줄/모눈/도트/무지/코넬 속지 삽입**)
  - **필기 합본 PDF 벡터 내보내기** (`pdf-lib`)
  - 내장 **샘플 하이퍼링크 다이어리** 원클릭 생성

### 고급 필기 & 다이어리 도구 (Milestone 2)

- **텍스트 타이핑 & 체크리스트 (`T`)**: 한글 IME 입력 지원, 글꼴(고딕·명조·고정폭)·크기·굵기/기울임·정렬·배경색 및 클릭 토글 체크리스트(`☐/☑`)
- **도형 자동 보정**: 직선·화살표·원·타원·사각형·삼각형(끝에서 0.45초 멈추면 자동 스냅)
- **올가미 도구**: 필기·도형·텍스트·이미지·스티커 선택 후 이동·크기·회전·색상 변경·페이지 간 복사/붙여넣기
- **이미지 삽입 & 자르기**: 사각형 자르기 및 자유 곡선(올가미) 자르기, 90° 회전
- **커스텀 스티커북**: 기본 다이어리 스티커 6종 + 이미지 업로드 + 내 필기 벡터 스티커 저장
- **확대 필기창 (Zoom Window)**: 하단 확대 창 필기 시 오른쪽 자동 넘김 & 줄바꿈 이동
- **마스킹 테이프**: 암기·단색·줄무늬·도트 패턴 테이프, 탭하여 내용 가리기/보기 토글
- **외부 PDF 날짜 연결 & S펜 개선**: PDF 텍스트 날짜 자동 탐색, 연속 날짜 매핑, 갤럭시 S펜 측면 버튼(`button 2 / 5`) 지우개 지원 + 설정 내 S펜 신호 테스트 영역

---

## 기기별 PWA 설치 방법

1. 배포 주소(`https://sprout0.github.io/syncote/`)로 접속합니다.
2. **iPadOS (Safari)**: 공유 버튼(`□↑`) → **홈 화면에 추가**
3. **갤럭시탭 / Android (Chrome)**: 브라우저 메뉴(`⋮`) → **앱 설치** 또는 **홈 화면에 추가**
4. **PC (Chrome / Edge)**: 주소창 오른쪽 **앱 설치 아이콘** 클릭

---

## 베타(테스트) 배포

`main`에 머지하기 전에 작업 브랜치를 실제 기기에서 시험할 수 있도록 같은 사이트의 하위 경로에 함께 배포합니다.

| 주소 | 내용 |
|---|---|
| `https://sprout0.github.io/syncote/` | 정식 버전 (`main`) |
| `https://sprout0.github.io/syncote/beta/` | 베타 버전 (가장 최근에 push된 `claude/*` 또는 `beta/*` 브랜치) |

- 작업 브랜치에 push하면 `beta-trigger.yml`이 `main`의 배포 워크플로를 실행해 `/syncote/beta/`를 갱신합니다. (이 기능은 `deploy.yml` 최신본이 `main`에 한 번 머지된 뒤부터 동작합니다.)
- Actions → *Deploy Syncote PWA to GitHub Pages* → **Run workflow**에서 `beta_ref`에 브랜치 이름을 넣어 직접 배포할 수도 있습니다.
- 베타는 화면 왼쪽 아래 **BETA** 표시가 있으며, 기기 저장소(IndexedDB `syncote_beta_db_v1`)·로그인 정보·Google Drive 폴더(`Syncote-beta/`)가 정식 버전과 완전히 분리되어 실제 노트에 영향을 주지 않습니다. (Google Calendar는 실제 캘린더를 사용합니다.)
- 베타 브랜치의 테스트나 빌드가 실패하면 정식 버전만 배포됩니다.

## 로컬 개발 및 테스트

```bash
npm install
npm run dev      # 로컬 개발 서버 실행
npm test         # Vitest 단위 테스트 실행
npm run lint     # oxlint 정적 검사
npm run build    # TypeScript 검사 + PWA 프로덕션 빌드
```

---

## 공용 데이터 포맷 (`Syncote/`)

모든 필기 좌표는 페이지 크기 기준 정규화 좌표(`[0..1]`) JSON으로 저장되어 기기 해상도에 무관하게 정렬되며, 추후 구글 드라이브 증분 동기화 및 네이티브 앱(`PencilKit` / `Android Ink API`) 확장 시 그대로 호환됩니다.

```text
Syncote/
├── syncote-index.json
├── stickers/
└── notebooks/<notebookId>/
    ├── meta.json
    ├── source.pdf
    └── pages/<pageId>.json
```

---

## Google Drive & Calendar 동기화 설정 방법

Syncote는 별도 백엔드 없이 브라우저(Google Identity Services OAuth)에서 직접 본인의 Google Drive(`Syncote/` 폴더) 및 Google Calendar와 동기화됩니다.

1. [Google Cloud Console](https://console.cloud.google.com/)에서 프로젝트를 선택/생성한 뒤 **Google Drive API**와 **Google Calendar API**를 사용 설정합니다.
2. **OAuth 동의 화면**을 구성하고, 테스트 단계일 경우 본인 Google 계정을 테스트 사용자에 추가합니다. (`drive.file`, `calendar.events` 범위 사용)
3. **사용자 인증 정보 → OAuth 클라이언트 ID 만들기 → 웹 애플리케이션**을 선택하고 **승인된 자바스크립트 원본(Authorized JavaScript origins)**에 아래 주소를 추가합니다:
   - `https://sprout0.github.io` (GitHub Pages 배포용)
   - `http://localhost:5173` (로컬 개발용)
4. 발급된 클라이언트 ID를 앱 내 **환경설정 → Google Drive & Calendar 동기화** 입력란에 붙여넣거나, GitHub 저장소 **Settings → Secrets and variables → Actions → Variables**에 `VITE_GOOGLE_CLIENT_ID` 변수로 등록하면 빌드 시 기본값으로 포함됩니다.

---

## 주요 구현 현황

- **Milestone 3 (구현 완료)**: Google Drive(`Syncote/`) 페이지 단위 자동 증분 동기화, 오프라인 dirty queue 및 충돌 병합(`conflictMerge`), 접이식 Google Calendar 사이드 패널(일정 조회/추가/삭제/페이지 체크리스트 삽입)

