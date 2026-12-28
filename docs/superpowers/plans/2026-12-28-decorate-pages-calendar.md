# 꾸미기 · 페이지 정리 · 일정 표시 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 스티커 정리·객체 잠금·폴더 색, 페이지 여러 장 이동·복사와 노트 복제, 기본 다이어리의 Google 일정 자동 표시를 순서대로 추가한다.

**Architecture:** 세 묶음은 서로 독립이고 묶음마다 따로 배포할 수 있다. 다른 노트로 옮긴 PDF 쪽은 필요한 쪽만 뽑은 작은 PDF("PDF 조각")를 기존 `assets` 저장소에 넣어 가리킨다. 일정은 노트에 저장하지 않고 화면에만 겹쳐 그린다.

**Tech Stack:** React, TypeScript, Zustand, Dexie, pdf.js, pdf-lib, Vitest, Playwright

**Spec:** 별도 문서 없음. 2026-12-28 대화에서 승인된 추천 순서(꾸미기 → 페이지 정리 → 일정)가 기준이다.

## Global Constraints

- 기존 노트·스티커·백업 파일은 그대로 열려야 한다. 새 필드는 모두 선택 항목(`?`)이고 Dexie 버전은 올리지 않는다.
- 새 패키지를 추가하지 않는다. pdf-lib은 지금처럼 필요할 때만 불러온다.
- 화면 문구는 한국어, 터치 버튼은 기존 버튼 크기를 따른다.
- 기능 하나에 브랜치 하나, 앞 브랜치 위에 쌓는다. PR과 머지는 사용자가 요청할 때만 한다.
- 각 Task: 실패하는 테스트 → 구현 → `npx tsc -b`, `npm run lint`, `npx vitest run`, `npm run build` 모두 통과 → 커밋.
- 각 브랜치 끝: Playwright로 해당 기능을 실제로 눌러 확인한다.

## Review Focus

1. 이미지 정리(`pruneUnusedAssets(0)`)를 눌러도 PDF 조각이 지워지지 않아야 한다 → Task 5
2. 페이지를 옮기는 도중 실패하면 원본이 그대로 남아야 한다 → Task 7
3. 방금 쓴 필기(저장 대기 260ms)도 함께 옮겨져야 한다 → Task 7
4. 스티커 여러 장 중 한 장이 깨진 파일이어도 나머지는 추가되어야 한다 → Task 2
5. 잠긴 큰 배경 사진 위에서도 손 도구로 화면을 밀 수 있어야 한다 → Task 3

## 파일 구조

| 파일 | 역할 |
|---|---|
| `src/db/storage.ts`, `src/sync/syncEngine.ts` | 스티커 묶음 처리, 폴더 색, PDF 조각 보관·동기화 |
| `src/components/editor/StickerDrawer.tsx` | 스티커 여러 장 추가·선택·분류 |
| `src/engine/elementLock.ts` (신규) | 잠글 수 있는 객체와 잠금 판단 |
| `src/engine/pdfPieces.ts` (신규) | PDF에서 쪽을 뽑아 조각 만들기 |
| `src/components/editor/usePdfSources.ts` (신규) | 쪽마다 맞는 PDF 문서 찾기 |
| `src/db/pageTransfer.ts` (신규) | 페이지 복사·이동·되돌리기, 노트 복제 |
| `src/components/editor/PageTransferModal.tsx` (신규) | 옮길 노트와 위치 고르기 |
| `src/engine/sampleDiaryLayout.ts` | 달력 칸 좌표, 일정이 들어갈 자리 |
| `src/components/editor/DiaryEventsLayer.tsx` (신규) | 다이어리 위 일정 표시 |

---

# 1묶음: 꾸미기

## 브랜치 `claude/sticker-organize`

### Task 1: 스티커 묶음 저장과 분류 변경 동기화

지금 동기화는 스티커의 `createdAt`만 비교해서, 분류를 바꿔도 다른 기기에 전달되지 않는다. 화면보다 이것을 먼저 고친다.

**Files:** Modify `src/types/schema.ts`, `src/db/storage.ts`, `src/sync/syncEngine.ts` · Test `src/__tests__/stickers.test.ts`, `src/__tests__/syncAndCalendar.test.ts`

**Interfaces (Produces):**
- `StickerItem.updatedAt?: number`, 원격 목록 `stickers: Record<string, { id; createdAt; updatedAt? }>`
- `addStickers(items: StickerItem[]): Promise<void>`
- `setStickerCategory(ids: string[], category: string): Promise<StickerItem[]>`
- `deleteStickers(ids: string[]): Promise<void>`
- `stickerVersion(s: { createdAt: number; updatedAt?: number }): number` = `updatedAt ?? createdAt`

- [ ] **Step 1: 실패하는 테스트**
  - `분류를 바꾸면 updatedAt이 찍히고 동기화 대기열에 들어간다`
  - `여러 개를 지우면 각각 삭제 기록이 남는다`: `expect(Object.keys((await loadSyncTombstones()).stickers).sort()).toEqual(['a', 'b'])`
  - 두 기기 테스트 `A에서 바꾼 분류가 B에 반영된다`: `expect(stickerOnB.category).toBe('봄')`
  - 두 기기 테스트 `둘 다 바꾸면 나중 변경이 남는다`
- [ ] **Step 2: 실패 확인** — `npx vitest run src/__tests__/stickers.test.ts src/__tests__/syncAndCalendar.test.ts`
- [ ] **Step 3: 구현** — 세 함수는 각각 한 트랜잭션. 동기화는 원격 버전이 마지막 동기화 버전과 로컬 버전보다 크면 내려받고, 로컬이 크면 올린다. `StickerSyncRecord`에 `syncedVersion?`을 추가하고 없으면 `syncedCreatedAt`을 쓴다. 삭제와 수정이 겹치면 지금처럼 삭제가 이긴다.
- [ ] **Step 4: 통과 확인 후 커밋**

### Task 2: 스티커북 화면

**Files:** Modify `StickerDrawer.tsx`, `src/store/useAppStore.ts`, `src/styles/` · Test `src/__tests__/stickers.test.tsx`

**Interfaces:** Consumes Task 1 · Produces 스토어 `addCustomStickers(items)`, `moveStickersToCategory(ids, category)`, `removeCustomStickers(ids)`

동작:
- 파일을 여러 장 고를 수 있다(`multiple`). 한 장씩 차례로 처리하고 `3/20 추가 중`을 표시한다.
- 지금 열려 있는 분류로 들어간다. '전체'나 기본 스티커 분류에서는 '내 스티커'로 들어간다.
- '선택' 버튼 → 여러 장 선택 → '분류 이동'(기존 분류 또는 새 이름) / '삭제'(확인 창). 기본 스티커는 선택할 수 없다.
- 내 분류는 이름을 바꿀 수 있다. '전체'와 기본 분류 이름은 쓸 수 없다.
- 삭제해도 페이지에 이미 붙인 스티커는 남는다. 확인 창에 이 내용을 적는다.

- [ ] **Step 1: 실패하는 테스트**
  - `세 장 중 한 장이 깨져도 두 장은 추가된다`: 알림 `스티커 2개를 추가했습니다. 1개는 열 수 없었습니다.`
  - `열린 분류에 추가된다`, `선택한 스티커를 새 분류로 옮긴다`, `기본 스티커는 선택되지 않는다`, `'전체'라는 분류 이름은 거부한다`
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인 후 커밋**
- [ ] **Step 5: 브라우저 확인** — PNG 30장 추가, 분류 이동, 새로고침 후 유지

## 브랜치 `claude/lock-objects`

### Task 3: 객체 잠금

**Files:** Create `src/engine/elementLock.ts` · Modify `schema.ts`(`ElementLayerOptions.locked?: boolean`), `ElementsOverlay.tsx`, `src/engine/lasso.ts`, `LassoSelectionOverlay.tsx`, `PageCanvas.tsx`, `useAppStore.ts` · Test `src/__tests__/elementLock.test.tsx`

**Interfaces (Produces):** `canLock(el: PageElement): boolean` (사진·스티커·텍스트·테이프만), `isLocked(el: PageElement): boolean`, 스토어 `setElementsLocked(pageId: string, ids: string[], locked: boolean): void` (실행 취소 가능)

동작:
- 선택 막대와 올가미 막대에 자물쇠 버튼을 둔다.
- 잠긴 객체는 이동·크기·회전·삭제가 안 되고 올가미에 잡히지 않는다. 펜으로 그 위에 쓸 수 있다.
- 손 도구로 톡 누르면 '잠금 해제'만 있는 막대가 나온다. 끌면 객체 대신 화면이 움직인다.
- 잠긴 테이프는 계속 열고 가릴 수 있고, 잠긴 체크리스트도 체크할 수 있다. 연결된 링크도 동작한다.
- 복제하거나 붙여넣은 사본은 잠기지 않은 상태다.

- [ ] **Step 1: 실패하는 테스트**
  - `올가미가 잠긴 객체를 건너뛴다`: `expect(selectItemsInLasso(all, [], [lockedImage, freeImage]).elementIds).toEqual(['free'])`
  - `잠긴 사진은 끌어도 좌표가 같다`, `잠긴 사진에서 시작한 손 도구 끌기는 이벤트를 막지 않는다`
  - `손 도구로 누르면 잠금 해제 버튼이 보인다`, `잠금은 실행 취소된다`, `잠긴 테이프도 열린다`, `사본은 잠기지 않는다`
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인 후 커밋**
- [ ] **Step 5: 브라우저 확인** — 터치와 펜 입력 각각으로 잠금·필기·해제

## 브랜치 `claude/folder-color`

### Task 4: 폴더 색, 달력 주 번호 중복

**Files:** Modify `schema.ts`(`Folder.color?: string`), `storage.ts`, `useAppStore.ts`, `LibraryView.tsx`, `src/engine/sampleDiary.ts` · Test `src/__tests__/convenience.test.tsx`, `src/__tests__/pdfExportAndSample.test.ts`

**Interfaces (Produces):** `setFolderColor(folderId: string, color: string | null): Promise<void>` (`updatedAt` 갱신), `weekRowLabels(year: number, month0: number): (string | null)[]`

동작:
- 폴더 메뉴에서 8색과 '기본' 중에 고른다. 사이드바와 폴더 이동 목록의 폴더 아이콘에 표시한다.
- 두 기기에서 같은 폴더의 이름과 색을 동시에 바꾸면 나중 변경 하나만 남는다(현재 폴더 병합 방식 유지).
- 주 번호는 2027년 1·2·10월에서 마지막 두 줄이 겹친다. 월말이 일요일인 달이다. 마지막 줄 번호를 비우고 링크는 유지한다. **새로 만드는 다이어리에만 적용된다.**

- [ ] **Step 1: 실패하는 테스트**
  - `폴더 색이 저장되고 다른 기기로 동기화된다`, `'기본'을 고르면 색이 지워진다`
  - `한 달 안에 같은 주 번호가 두 번 나오지 않는다`: 12개월 모두에서 `expect(new Set(shown).size).toBe(shown.length)`
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인 후 커밋**

---

# 2묶음: 페이지 정리

## 브랜치 `claude/pdf-pieces`

지금은 노트 하나에 원본 PDF가 하나뿐이라, 다른 노트로 옮긴 PDF 쪽은 배경을 잃는다. 이를 먼저 해결한다. 받는 노트의 원본 PDF에 덧붙이는 방법은 두 기기가 동시에 옮기면 한쪽이 사라질 수 있어 쓰지 않는다.

### Task 5: PDF 조각 만들기·보관

**Files:** Create `src/engine/pdfPieces.ts` · Modify `schema.ts`, `storage.ts`, `syncEngine.ts`, `backup.ts`, `storageDiagnostics.ts`, `pageAssets.ts` · Test `src/__tests__/pdfPieces.test.ts`

**Interfaces (Produces):**
- `PageRef.pdfAssetId?: string` — 있으면 `pdfPageNumber`는 이 조각 안의 쪽 번호
- `extractPdfPages(source: ArrayBuffer, pageNumbers: number[]): Promise<Blob>` — 고른 쪽끼리의 링크는 유지 (`copySourcePages`, `reconnectLinks` 재사용)
- `collectNotebookAssetIds(nb: Pick<NotebookMeta, 'pages'>): string[]`
- `getPdfPieceBlob(assetId: string): Promise<Blob | null>`

- [ ] **Step 1: 실패하는 테스트**
  - `고른 쪽만 담고 서로의 링크를 유지한다`: `expect(doc.getPageCount()).toBe(2)`
  - `이미지 정리 후에도 노트가 쓰는 조각은 남는다`: `await pruneUnusedAssets(0); expect(await getPdfPieceBlob(id)).not.toBeNull()`
  - `백업하고 복원하면 조각도 돌아온다`, `두 번째 기기가 조각을 내려받는다`
  - `저장 공간 화면이 조각을 '사용 안 함'으로 세지 않는다`
- [ ] **Step 2: 실패 확인 → Step 3: 구현** — 동기화는 노트 정보를 올리기 전에 조각을 먼저 올린다. 내려받기에 실패한 조각은 다음 동기화 때 다시 시도한다.
- [ ] **Step 4: 통과 확인 후 커밋**

### Task 6: PDF 조각을 쓰는 모든 화면

**Files:** Create `usePdfSources.ts` · Modify `EditorView.tsx`, `PageThumbnailGrid.tsx`, `PageSearchPanel.tsx`, `ZoomWindow.tsx`, `PageDrawer.tsx`, `src/engine/pageThumbnail.ts`, `src/engine/pdfExport.ts`, `src/engine/exportFiles.ts`, `src/engine/dateDetect.ts`, `src/engine/sampleDiaryLayout.ts`, `src/utils/pageOps.ts` · Test `src/__tests__/pdfPieces.test.ts`

**Interfaces (Produces):** `usePdfSources(notebook: NotebookMeta): { mainDoc: PDFDocumentProxy | null; docFor(page: PageRef): PDFDocumentProxy | null }`, `samePdfSource(a: PageRef, b: PageRef): boolean`

- [ ] **Step 1: 실패하는 테스트**
  - `원본 PDF와 조각이 섞인 노트를 내보내면 각 쪽의 배경이 맞다`
  - `조각 안의 링크는 같은 조각의 쪽으로만 이동한다`
  - `목차와 날짜 찾기는 조각 쪽을 원본 쪽으로 착각하지 않는다`
  - `기본 다이어리의 자동 트래커가 조각 쪽에 생기지 않는다`
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인 후 커밋**

## 브랜치 `claude/page-multi-select`

### Task 7: 페이지 복사·이동 엔진

**Files:** Create `src/db/pageTransfer.ts` · Modify `useAppStore.ts`, `src/utils/pageOps.ts` · Test `src/__tests__/pageTransfer.test.ts`

**Interfaces (Produces):**
```ts
type PagePosition = { at: 'start' } | { at: 'end' } | { at: 'after'; pageId: string };
interface TransferResult { newPageIds: string[]; undo: () => Promise<boolean> }
transferPages(p: { sourceId: string; targetId: string; pageIds: string[]; position: PagePosition; mode: 'copy' | 'move' }): Promise<TransferResult>
movePagesWithin(pages: PageRef[], pageIds: string[], position: PagePosition): PageRef[]
```
스토어: `transferSelectedPages(...)`, `deletePages(pageIds: string[]): Promise<void>` (기존 `deletePage`는 한 장짜리 호출로 바꾼다)

규칙:
- 시작 전에 저장 대기 중인 필기를 저장한다. 조각을 먼저 만들고, 나머지 저장은 한 트랜잭션으로 한다.
- 순서는 원래 노트의 쪽 순서를 따른다. 새 쪽·필기·객체는 새 id를 받는다. 같은 노트 안 이동은 id를 유지하고 순서만 바꾼다.
- 함께 옮긴 쪽끼리의 링크는 유지하고, 남겨진 쪽을 가리키는 링크는 지운다.
- 이동하면 북마크와 날짜 연결도 옮긴다. 받는 노트에 같은 날짜가 있으면 받는 노트 것을 유지한다. 복사는 둘 다 옮기지 않는다.
- 트래커 블록은 날짜를 고정해 옮기지만, 기록은 받는 노트의 것을 보여준다. 옮길 쪽에 블록이 있으면 실행 전에 알린다.
- 모든 쪽을 이동하거나 삭제하려 하면 `최소 1개의 페이지가 필요합니다.`로 막고, 복사는 허용한다.
- 되돌리기는 옮긴 사본이 그 뒤로 수정되지 않았을 때만 한다. 수정됐으면 `false`를 돌려주고 아무것도 바꾸지 않는다.

- [ ] **Step 1: 실패하는 테스트** — 위 규칙마다 하나씩, 그리고
  - `저장에 실패하면 두 노트가 그대로다`
  - `방금 쓴 획도 옮겨진다`: `expect(copied.strokes).toHaveLength(1)`
  - `사진이 있는 쪽을 옮겨도 사진이 남는다`
  - 두 기기 테스트 `A에서 옮긴 쪽이 B에서 한 번만 보인다`
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인 후 커밋**

### Task 8: 여러 장 선택 화면

**Files:** Create `PageTransferModal.tsx` · Modify `PageDrawer.tsx`, `PageThumbnailGrid.tsx`, `src/styles/` · Test `src/__tests__/pageThumbnails.test.tsx`

동작:
- 미리보기에 '선택' 버튼을 둔다. 선택 중에는 누르면 체크되고, 길게 눌러 끌기는 꺼진다.
- 막대: `N쪽 선택`, 전체 선택, 이동, 복사, 삭제, 취소. 삭제와 이동에는 '되돌리기'가 뜬다.
- 이동·복사 창: 노트 검색 목록('이 노트' 포함, 휴지통 제외) + 맨 앞/맨 뒤/○쪽 뒤.
- 복사는 완료 알림만 표시한다(원본이 그대로라 되돌리기가 필요 없음).

- [ ] **Step 1: 실패하는 테스트** — `선택 중 누르면 이동하지 않고 체크된다`, `선택 중에는 끌기가 시작되지 않는다`, `전부 선택하면 이동·삭제가 꺼지고 복사는 켜져 있다`, `노트를 바꾸면 선택이 풀린다`
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인 후 커밋**
- [ ] **Step 5: 브라우저 확인** — 기본 다이어리 5쪽을 새 노트로 이동 → 배경·필기·링크 확인 → 되돌리기 → 내보내기

## 브랜치 `claude/duplicate-notebook`

### Task 9: 노트 복제

**Files:** Modify `src/db/pageTransfer.ts`, `useAppStore.ts`, `NotebookCard.tsx` · Test `src/__tests__/pageTransfer.test.ts`

**Interfaces (Produces):** `duplicateNotebook(notebookId: string): Promise<NotebookMeta>`

- 제목은 `<원래 제목> 사본`, 이미 있으면 `사본 2`. 같은 폴더에 만들고 태그·표지·날짜 연결·트래커 기록·원본 PDF를 복사한다.
- 대표 다이어리·즐겨찾기·빠른 메모 표시는 복사하지 않는다. 원본 PDF 크기만큼 저장 공간을 더 쓴다.

- [ ] **Step 1: 실패하는 테스트** — `사본의 필기를 바꿔도 원본은 그대로다`, `링크와 날짜 연결이 사본의 쪽을 가리킨다`, `대표 다이어리와 빠른 메모 표시는 빠진다`, `사본의 사본은 '사본 2'다`
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인 후 커밋**

---

# 3묶음: 일정

## 브랜치 `claude/diary-events`

### Task 10: 다이어리에 Google 일정 표시

**Files:** Create `DiaryEventsLayer.tsx` · Modify `sampleDiaryLayout.ts`, `sampleDiary.ts`, `PageCanvas.tsx`, `CalendarDrawer.tsx`, `useMonthEvents.ts`, `schema.ts`(`AppSettings.showDiaryEvents: boolean`, 기본 `false`), `src/db/defaults.ts` · Test `src/__tests__/diaryEvents.test.tsx`

**Interfaces (Produces):**
- `monthGridRects(f: DiaryFrame, year: number, month0: number): { stripW: number; dowH: number; cells: (Rect & { dateKey: string })[] }` — PDF를 그릴 때도 이 함수를 써서 위치가 어긋나지 않게 한다
- `diaryEventSlots(t: DiaryTemplate, pdfPageNumber: number): { dateKey: string; x: number; y: number; w: number; h: number; maxLines: number }[]` (0~1 좌표)

동작:
- 캘린더 서랍의 '다이어리에 일정 표시'로 켠다. 기본은 꺼짐이다.
- 월간은 날짜 칸 아래쪽 2줄, 주간은 요일 카드 아래쪽 3줄, 일간은 TO DO 아래쪽 4줄. 넘치면 마지막 줄에 `+N`을 표시한다.
- 필기 아래에 옅게 그리고, 누를 수 없으며, 노트에 저장하지 않는다. 내보내기·미리보기·표지·동기화 파일에도 들어가지 않는다.
- 화면에 보이는 쪽의 달만 읽고, 같은 달은 5분 안에 다시 요청하지 않는다. 오프라인이면 저장된 일정을 보여준다.
- 기본 다이어리(`diaryTemplate`이 있는 노트)에서만 된다. 외부 PDF는 날짜 칸 위치를 알 수 없어 기존 '체크리스트로 넣기'를 쓴다. 조회 대상은 지금처럼 Google 기본 캘린더 하나다.

- [ ] **Step 1: 실패하는 테스트**
  - `월간 칸 좌표가 PDF의 날짜 링크 위치와 같다` (가로·세로, 12개월)
  - `주간·일간 자리의 날짜가 dateMap과 같다`
  - `모든 주간 쪽의 7일이 그 쪽이 읽는 달 범위 안에 있다`
  - `일정이 5개면 3줄 자리에 2개와 '+3'이 나온다`
  - `자정을 넘기는 일정과 종일 일정이 맞는 날짜에 나온다`
  - `꺼져 있으면 Google에 요청하지 않는다`, `보이는 주간 쪽 3개가 같은 달이면 요청은 한 번이다`
  - `일정을 켜도 페이지 저장 내용이 바뀌지 않는다`
- [ ] **Step 2: 실패 확인 → Step 3: 구현 → Step 4: 통과 확인 후 커밋**
- [ ] **Step 5: 브라우저 확인** — 가짜 일정으로 가로·세로, 주간·일간 다이어리 화면을 찍어 겹침 확인
