import { paxAmericanaPages } from './pax-americana-data.js';
import { reviewedLayout } from './reviewed-layout.js';

function paxAmericanaLayout(book, page) {
  if (book.id !== 'pax-americana-directors-cut' || book.pages !== paxAmericanaPages.length) return;
  const layout = reviewedLayout(paxAmericanaPages[page - 1]);
  // В разворотах и группах связанных реплик высота строки не определяет порядок чтения.
  layout.dialogues.forEach((box, index) => {
    box.readingIndex = index;
  });
  return { ...layout, cover: page === 1 };
}

export { paxAmericanaLayout };
