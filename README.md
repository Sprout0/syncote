# Syncote

**Local-First Cross-Platform PDF Handwriting & Digital Diary PWA**  
아이패드(Apple Pencil), 갤럭시탭/안드로이드(S Pen), PC를 모두 아우르는 로컬 우선 PDF 필기 및 디지털 다이어리 웹앱입니다.

---

## 주요 기능 (Milestone 1)

- **로컬 우선(Local-First) PWA 저장소**: 별도 서버 없이 브라우저 IndexedDB(`Dexie`)에 즉시 저장되며 오프라인에서도 동작합니다.
- **폴더 · 즐겨찾기 · 태그 라이브러리**: 노트북/PDF 관리, 표지 미리보기, **대표 다이어리 지정 → 오늘 날짜 페이지 원탭 바로 열기** 지원.
- **PDF 뷰어 & 하이퍼링크 지원**:
  - 노트북별 **세로 연속 스크롤 / 가로 1페이지 / 양면 펼침** 전환
  - **읽기 전용 모드**: PDF 내부 하이퍼링크 원탭 이동 (`이전 페이지` 복귀 버튼 제공)
  - **일반 필기 모드**: 실수로 눌리지 않도록 **길게 누르기(Long-Press ≥ 420ms)** 로만 하이퍼링크 이동
- **저지연 2-레이어 잉크 엔진**:
  - `perfect-freehand` + `getCoalescedEvents()` + `desynchronized` 캔버스
  - **만년필 · 볼펜 · 브러시 · 형광펜**(블렌딩 & 직선 스냅), **획/부분 지우개**(형광펜만 지우기 옵션), **즐겨찾기 펜 바**
  - **팜 리젝션(펜 전용 모드)** 토글, **S펜 측면 버튼 지우개**, **두 손가락 탭 Undo / 세 손가락 탭 Redo / 핀치 줌**
- **문구류 & 다크모드 UX**:
  - 라이트 / 다크 테마 + **PDF 야간 반전 모드**(내보내기 원본 유지)
  - **상단 / 좌측 / 우측 툴바 도킹 전환**
  - 페이지 서랍(순서 이동, 90° 회전, 복제, 삭제, 북마크, PDF 목차, **줄/모눈/도트/무지/코넬 속지 삽입**)
  - **필기 합본 PDF 벡터 내보내기** (`pdf-lib`)
  - 내장 **샘플 하이퍼링크 다이어리** 원클릭 생성

---

## 기기별 PWA 설치 방법

1. 배포 주소(`https://sprout0.github.io/syncote/`)로 접속합니다.
2. **iPadOS (Safari)**: 공유 버튼(`□↑`) → **홈 화면에 추가**
3. **갤럭시탭 / Android (Chrome)**: 브라우저 메뉴(`⋮`) → **앱 설치** 또는 **홈 화면에 추가**
4. **PC (Chrome / Edge)**: 주소창 오른쪽 **앱 설치 아이콘** 클릭

---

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

## 로드맵

- **Milestone 2**: 올가미 도구, 도형 자동 보정, 텍스트 상자 & 이미지 자유/사각형 자르기, 커스텀 스티커북, 확대 필기창(Zoom Window), 마스킹 테이프
- **Milestone 3**: Google Drive(`Syncote/`) 페이지 단위 자동 증분 동기화, 오프라인 충돌 병합, 접이식 Google Calendar 사이드 패널 연동
