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

Open the local URL printed by Vite. You can explore the reading list immediately. Comic pages come from your own library. The build and automated tests work without a collection.

| Shelf                        | What you can do                                                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **На плате** · Local library | Browse volumes and individual issues, search by issue number such as `#34.2`, or open a volume's table of contents.                                                            |
| **Думсдей** · Doomsday       | Follow a curated reading order across series. Open a matching local edition or follow a link to the official Marvel reader, which requires internet access and a subscription. |

The reading order draws on [VerseDB](https://versedb.com/blog/avengers-doomsday-reading-guide) and [Comic Book Treasury](https://www.comicbooktreasury.com/jonathan-hickmans-avengers-reading-order/). Choose **По аркам** to explore branches or **Все подряд → По порядку** for a continuous list.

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

For a longer book, add consecutive JPEGs starting at `1.jpg` and update `pages`. Give each new edition a distinct ID so cached pages stay associated with the right book. Chapter boundaries in [editions.js](src/editions.js) and [extra-chapters.js](src/extra-chapters.js) depend on the exact edition.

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
