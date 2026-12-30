import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

export interface CoverModel {
  id: string;
  title: string;
  cover?: string;
  fallback?: string;
  number?: string;
  badge?: boolean;
}

const tones = ['#143995', '#ce321b', '#6b2574', '#006d68'];

function CoverImage({ model }: { model: CoverModel }) {
  const { id, title, cover, fallback, number, badge } = model;
  // Полное обновление полки даёт обложке новую попытку даже с прежним URL.
  // При локальном обновлении после onError сохраняется модель текущей попытки.
  const [failure, setFailure] = useState<{ model: CoverModel; count: number }>();
  const failed = failure?.model === model ? failure.count : 0;
  const src = failed === 0 ? cover : failed === 1 ? fallback : undefined;
  return (
    <>
      {src ? (
        <img
          loading="lazy"
          decoding="async"
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setFailure({ model, count: failed + 1 })}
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
      )}
      {number && (badge || failed > 0) && <span class="issueNo">{'№' + number}</span>}
    </>
  );
}

export function Cover({ model, children }: { model: CoverModel; children?: ComponentChildren }) {
  return (
    <span class="cover">
      <CoverImage key={model.cover} model={model} />
      {children}
    </span>
  );
}
