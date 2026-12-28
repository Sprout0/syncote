import type { LibrarySort, NotebookMeta } from '../types/schema.ts';

export const LIBRARY_SORT_LABELS: Record<LibrarySort, string> = {
  recent: '최근 수정순',
  title: '이름순',
  created: '만든 날짜순',
};

export function sortNotebooks(notebooks: NotebookMeta[], by: LibrarySort): NotebookMeta[] {
  const compare: Record<LibrarySort, (a: NotebookMeta, b: NotebookMeta) => number> = {
    recent: (a, b) => b.updatedAt - a.updatedAt,
    title: (a, b) => a.title.localeCompare(b.title, 'ko', { numeric: true }),
    created: (a, b) => b.createdAt - a.createdAt,
  };
  return [...notebooks].sort((a, b) => compare[by](a, b) || a.id.localeCompare(b.id));
}
