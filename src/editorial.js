import { arkham } from './arkham-data.js';
import { reviewedLayout } from './reviewed-layout.js';

// Идентификатор привязан к конкретному изданию, нумерация с физической обложки.
const editions = new Map([[arkham.id,arkham.pages]]);

function editorialLayout(book,page,sha256) {
  const pages = editions.get(book.id);
  if (!pages || book.pages!==pages.length || !Number.isInteger(page) ||
      page<1 || page>book.pages) return;
  const [hash,frames,text] = pages[page-1];
  if (sha256 && sha256!==hash) return;
  const layout = reviewedLayout([frames,text]);
  layout.dialogues.forEach((box,index) => { box.readingIndex = index; });
  return {...layout,editorial:book.id,cover:page===1};
}

export { editorialLayout };
