import * as jsx from '@reatom/jsx';
import { atom } from '@reatom/core';

export interface CoverModel {
  id: string;
  title: string;
  cover?: string;
  fallback?: string;
  number?: string;
  badge?: boolean;
}

const tones = ['#143995', '#ce321b', '#6b2574', '#006d68'];

export function Cover({
  model,
  children,
}: {
  model: CoverModel;
  children?: jsx.JSX.ElementChildren;
}) {
  const { id, title, cover, fallback, number, badge } = model;
  // Каждый экземпляр независимо пробует основной адрес, затем резервный.
  const failed = atom(0, 'cover.failed');
  return (
    <span class="cover">
      {() => {
        const attempt = failed();
        const src = attempt === 0 ? cover : attempt === 1 ? fallback : undefined;
        return src ? (
          <img
            loading="lazy"
            decoding="async"
            alt=""
            referrerpolicy="no-referrer"
            on:error={() => failed.set(attempt + 1)}
            src={src}
          />
        ) : (
          <span
            class="poster"
            aria-hidden="true"
            style={{ '--tone': tones[(Number(id) || 0) % tones.length] }}
          >
            <small>PANEL</small>
            <strong>{title}</strong>
            <small>{'ID ' + id}</small>
          </span>
        );
      }}
      {() => number && (badge || failed() > 0) && <span class="issueNo">{'№' + number}</span>}
      {children}
    </span>
  );
}
