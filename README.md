# ComicNook

**English** · [Русский](README.ru.md)

ComicNook is a self-hosted comic reader for phones and desktops. Browse a collection on your home server, save a story arc before a trip, and pick up where you left off without a connection. The app appears as **Panel** in the interface and source code. On a small screen, Panel can guide you through each frame and zoom in on dialogue.

<p align="center">
  <img src="docs/screenshots/library.png" width="31%" alt="Library showing three volumes">
  <img src="docs/screenshots/reader.png" width="31%" alt="First page of the sample comic Orbit">
  <img src="docs/screenshots/settings.png" width="31%" alt="Reader settings with panel transition options">
</p>

<p align="center"><em>Library, reader and reading preferences with synthetic artwork. The app interface is in Russian.</em></p>

[Quick start](#quick-start) · [Try offline reading](#try-offline-reading) · [Reader controls](#reader-controls) · [Hosting](#hosting) · [Tests](#tests)

## Quick start

Use **Node.js 24+** and **pnpm 10.31.0**. To get started, run

```sh
git clone https://github.com/khmilevoi/ComicNook.git
cd ComicNook
pnpm install --frozen-lockfile
pnpm dev
```

Откройте локальный адрес, который напечатал Vite. Для сборки и проверок не нужна
личная коллекция. Книги появляются после подключения вашей библиотеки.

В разделе **На плате** можно искать выпуски по номеру, открывать оглавление
и скачивать книги. Для подборок, глав и порядка чтения подключите
[профиль библиотеки](tools/PROFILE.md). Пример ниже работает без профиля.

## Try offline reading

The service worker needs a nonempty `/library/index.json`. In a fresh checkout, a single JPEG you own is enough to try the complete download flow. If you already have a library, preserve your staging files and catalog.

1. Create `.panel-stage/library/demo/`. Save the JPEG there twice, as `cover.jpg` and `1.jpg`.
2. Save this array in `.panel-stage/pdfs.json`.

   ```json
   [{ "id": "demo", "title": "My first comic", "pages": 1 }]
   ```

3. Run `node tools/catalog.mjs --preview` to validate the files and generate the index. The flag allows a partial collection.
4. Run `pnpm build`. Copy the entire `.panel-stage/library/` directory to `public/library/` so that `public/library/index.json` exists.
5. Start `pnpm preview` and open its local URL. On **На плате**, open the book's **…** menu and choose **Скачать книгу**. Wait for **Скачано** in **Загрузки**. Take the browser offline and open **Загрузки → Читать**.

Для многостраничной книги пронумеруйте JPEG начиная с `1.jpg` и обновите `pages`.
У каждого издания должен быть свой идентификатор. Так офлайн-копии, границы глав
и разметка останутся привязаны к нужной версии оригинала.
Подготовку PDF и архивов описывает [руководство по импорту](tools/IMPORT.md).

### Take an arc with you

In Android Chrome, open your server over HTTPS and install Panel from **Загрузки** or the browser's home screen menu. Start a branch in **По аркам** and choose a download mode.

- **По пять** keeps up to five unread issues per active arc. Once the final page loads and you leave the issue, Panel can remove its automatic copy and refill the queue.
- **Целиком** saves every available issue, including ones you have read. These copies remain until you remove them in **Загрузки**.

Когда в загрузках появляется **Можно свернуть Panel**, Chrome принял передачу текущей
книги или выпуска. В режимах **По пять** и **Целиком** следующий выпуск выбирает
открытое приложение. Если закрыли вкладку, вернитесь в Panel для продолжения очереди.
Если фоновая передача недоступна, оставьте Panel открытым. Перед отключением от сети
дождитесь отметки **Скачано**. После паузы нажмите **Продолжить**.

При загрузке во вкладке Panel запрашивает до трёх страниц одновременно. На устройствах
с достаточным запасом памяти и процессорных ядер Panel может сжимать две страницы
параллельно. Запись идёт по порядку, чтобы после обрыва продолжить с пропущенной
страницы. Скоростью сетевой передачи в режиме Background Fetch управляет браузер.

Готовые переводы скачиваются по два, когда загрузка оригиналов закончилась.
Если свернуть Panel, уже начатая партия переводов может завершиться, пока браузер
оставляет вкладку активной. Для получения новых переводов вернитесь к читалке.

Panel stores pages in IndexedDB and caches the interface, index and thumbnails separately. It limits saved pages to 1 GiB and reserves 32 MiB when the browser reports a storage quota. Shared pages count once. Browser cleanup can erase offline data, so test the book in airplane mode before leaving home.

## Reader controls

| Action               | Gesture or control                                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Move forward or back | Swipe left or right, use the arrow keys, or tap the arrows.                                                                       |
| Change reading mode  | Open the gear menu. Choose **Страница** for a full page, **По ширине** to fit the width, or **По кадрам** for guided reading.     |
| Inspect a panel      | Tap a frame in the page overview. Pinch to zoom and drag to pan. Pinch back to reset, then pinch again to return to the overview. |
| Skip to a page       | Use the double arrows in guided mode, drag the slider, or tap the page number.                                                    |
| Find an issue        | Tap the volume title to open its table of contents at the current chapter.                                                        |

Guided reading starts with the whole page. Panel detects gutters and borders on the device, then orders frames left to right and top to bottom. **Умное приближение диалогов** adds close-ups of speech bubbles before returning to the frame. Turn it off to step directly between frames. Overlapping panels and angled borders can confuse detection. Switch to full-page mode when the layout calls for it.

## Hosting

Run `pnpm build` and serve only `public/` on a trusted network. Deploy the manifest and three icons first, then `index.html`, then `sw.js`. Keep `public/library/` and the progress database separate from build updates. Use one stable HTTPS origin on each device because the browser keeps a separate store per origin.

> Anyone who can reach the library server can read its contents. Keep the service private and avoid forwarding its port to the internet.

### Optional services

Готовый перевод и порядок чтения можно [загрузить на сервер](tools/REVIEWED.md)
вместе или по отдельности. Читалка получает координаты при открытии книги
и сохраняет их для офлайна. Для новой книги пересобирать Panel не потребуется.
Сначала сверьте пакет с сервером без записи. Для первой публикации используйте
`--expect none`. Для обновления вместо `none` укажите значение `before` из плана.

```sh
python tools/reviewed.py plan ./issue
python tools/reviewed.py publish ./issue --expect none
```

- **[Progress sync](sync/README.md)** uses a shared SQLite profile for positions in local books, favorites and read status. **Добавить → Экспорт** saves a JSON backup that may include custom covers. Comic pages stay out of the backup. Import replaces the list after confirmation.
- **[Russian translation](translation/README.md)** sends recognized text to DeepL and consumes the configured account's character quota. Reading an issue for three seconds or using **По пять** can queue translations. Manual downloads and **Целиком** alone do not request new translations. **RU 5/20** means five translated pages are available offline.

Marvel links open the official site. Panel does not receive your Marvel password or subscription reading position. The browser may load cover previews from external servers. See [sources and third-party terms](CREDITS.md).

## Структура проекта

Клиент находится в [src/](src/). У библиотеки, читалки, загрузок и других частей
приложения свои каталоги. [Карта модулей](README.ru.md#структура-проекта) показывает,
где искать код и проверки каждой части.

## Tests

Use Python 3.11+ for translation tests. On Linux or macOS, run

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r translation/requirements-test.txt
```

On Windows, use PowerShell.

```powershell
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r translation/requirements-test.txt
```

Для проверки Background Fetch установите стабильную версию Google Chrome.
Для браузерных тестов установите Chromium.

```sh
pnpm exec playwright install chromium --only-shell
```

Для локального исправления достаточно проверить затронутое поведение и смежные случаи.
Выбирайте профили Chromium (`desktop`, `portrait`, `landscape`) по затронутым экранам
и ориентациям. Полный повтор `pnpm test:e2e` необязателен. Сохраняйте принятые снимки
без изменений. Перед отдельным запуском `pnpm test:node` выполните `pnpm build`.

Запускайте полный набор `pnpm check:all` при масштабных изменениях, риске регрессий в нескольких
подсистемах, неясной области влияния или по прямой просьбе пользователя. Команда запускает
линтер, проверку типов и оформления, сборку, тесты Node.js, Python и Playwright.

The [browser setup](e2e/README.md), [coverage matrix](TESTING.md) and [detailed operations guide](README.ru.md) are in Russian.
