import { weaponXPages } from './weapon-x-data.js';
import { reviewedLayout } from './reviewed-layout.js';

function weaponXLayout(book, page) {
  if (book.id !== 'wolverine-weapon-x-gallery' || book.pages !== weaponXPages.length) return;
  return reviewedLayout(weaponXPages[page - 1]);
}

export { weaponXLayout };
