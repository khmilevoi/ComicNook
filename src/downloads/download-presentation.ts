const statusNames = {
  ready: 'Скачано',
  downloading: 'Загрузка',
  waiting: 'Ждём связи с платой',
  paused: 'Пауза',
  error: 'Ошибка',
};

interface PageProgress {
  done: number;
  total: number;
}

interface Download extends PageProgress {
  status: keyof typeof statusNames;
  bytes: number;
  smart?: boolean;
  arc?: boolean;
  reused: number;
  ru: number;
  error?: string;
}

type Transfer =
  | {
      phase: 'network' | 'processing' | 'stopping';
      downloaded: number;
      total: number;
    }
  | null
  | undefined;

export function bytes(n: number): string {
  const unit = n >= 2 ** 30 ? 3 : n >= 2 ** 20 ? 2 : n ? 1 : 0;
  const value = n / 1024 ** unit;
  const size = value.toLocaleString('ru-RU', { maximumFractionDigits: value < 10 ? 2 : 1 });
  return size + ' ' + ['Б', 'КиБ', 'МиБ', 'ГиБ'][unit];
}

export function statusLine(item: Download, translation?: string, serverReady?: number): string {
  const prefix = item.smart ? 'Авто · ' : item.arc ? 'Арка · ' : '';
  const pages = item.status === 'ready' ? item.total : item.done + ' из ' + item.total;
  const parts = [prefix + statusNames[item.status], pages + ' стр.', bytes(item.bytes)];
  if (item.reused) parts.push('Общих стр. ' + item.reused);
  if (serverReady !== undefined && item.ru < item.done) {
    parts.push('На устройстве RU ' + item.ru + '/' + item.total);
    parts.push('На плате RU ' + serverReady + '/' + item.total);
  } else if (item.ru) parts.push('RU ' + item.ru + '/' + item.total);
  let text = parts.join(' · ');
  if (item.error) text += ' — ' + item.error;
  if (item.ru < item.done && translation) text += ' · ' + translation;
  return text;
}

// Network progress counts bytes. Once saving starts, the worker reports pages.
// A null value means indeterminate progress. An omitted max preserves the scale.
export function backgroundProgress(
  item: PageProgress,
  transfer: Transfer,
): { text: string; max?: number; value: number | null } {
  if (transfer?.phase === 'network') {
    const { downloaded, total } = transfer;
    return {
      text: 'В фоне · ' + bytes(downloaded) + (total ? ' из ' + bytes(total) : ''),
      max: total || 1,
      value: total ? downloaded : null,
    };
  }
  if (transfer?.phase === 'processing') {
    const done = Math.max(item.done, transfer.downloaded);
    return {
      text: 'Сохранение · ' + done + ' из ' + item.total + ' стр.',
      max: item.total,
      value: done,
    };
  }
  return {
    text: transfer?.phase === 'stopping' ? 'Останавливаем…' : 'Подготовка загрузки…',
    value: null,
  };
}

export function launchLabel(active: PageProgress | undefined, transfer: Transfer): string {
  if (!active) return 'Загрузки';
  if (transfer?.phase === 'processing') return 'Сохранение';
  const ratio =
    transfer?.phase === 'network' && transfer.total
      ? transfer.downloaded / transfer.total
      : active.done / active.total;
  return Math.floor(ratio * 100) + '%';
}

interface PanelState {
  background: { id: string } | null;
  active: string | null;
  items: readonly Pick<Download, 'status'>[];
}

export function panelNotice(state: PanelState, transfer: Transfer, offline: boolean): string {
  if (state.background) {
    switch (transfer?.phase) {
      case 'network':
        return 'Можно свернуть Panel. Оставайся в домашней сети до конца передачи.';
      case 'processing':
        return 'Сохраняем страницы для чтения без сети. Можно свернуть Panel.';
      case 'stopping':
        return 'Останавливаем передачу и сохраняем полученные страницы.';
      default:
        return 'Подключаем фоновую загрузку…';
    }
  }
  if (state.active) return 'Фоновая загрузка недоступна. Оставь Panel открытым.';
  if (state.items.some((item) => item.status === 'waiting')) {
    return 'Загрузка продолжится автоматически, когда плата снова будет доступна.';
  }
  return offline ? 'Нет связи с платой. Скачанное можно читать.' : '';
}
