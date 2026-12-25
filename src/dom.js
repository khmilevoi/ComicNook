function $(selector) { return document.querySelector(selector); }
const $$ = selector => [...document.querySelectorAll(selector)];
const make = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
function icon(id, cls = '') {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  node.setAttribute('class', 'i ' + cls);
  node.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(node.namespaceURI, 'use');
  use.setAttribute('href', '#' + id);
  node.append(use);
  return node;
}

function coverStatus(cls, iconId, label) {
  const tag = make('span','coverStatus ' + cls);
  tag.title = label;
  tag.setAttribute('role','img');
  tag.setAttribute('aria-label',label);
  tag.append(icon(iconId));
  return tag;
}

function setDownloaded(card, downloaded) {
  const cover = card.querySelector('.cover');
  const tag = cover.querySelector('.downloaded');
  if (downloaded && !tag) {
    cover.append(coverStatus('downloaded','download','Скачано'));
    card.querySelector('.book').setAttribute('aria-description','Скачано');
  } else if (!downloaded && tag) {
    tag.remove();
    card.querySelector('.book').removeAttribute('aria-description');
  }
}

export { $, $$, coverStatus, icon, make, setDownloaded };
