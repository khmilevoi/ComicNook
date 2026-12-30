import { expect } from './fixtures.mjs';

export async function openVolumes(page, { repeatedIssue = false } = {}) {
  const cover = await (await page.request.get('/library/orbit/cover.jpg')).body();
  // Ответ совпадает с фикстурой. Исключаем второй сетевой переход при запуске синхронизации.
  await page.route('**/api/progress', (route) => route.fulfill({ json: [] }));
  await page.route('https://test.invalid/**', (route) =>
    route.fulfill({ contentType: 'image/png', body: cover }),
  );
  await page.route('**/library/**/*.jpg*', (route) =>
    route.fulfill({ contentType: 'image/png', body: cover }),
  );
  await page.route('**/library/index.json', (route) =>
    route.fulfill({
      json: [
        { id: 'comet-alt', title: 'Комета', pages: 51 },
        { id: 'comet', title: 'Комета · Архив', pages: 50 },
        { id: 'orbit-vol-1', title: 'Орбита', pages: 260 },
      ],
    }),
  );
  await page.route('/', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      /(id="libraryProfile">)(.*?)(<\/script>)/,
      (_, start, json, end) => {
        const profile = JSON.parse(json);
        profile.volumeGroups = [['comet-alt', 'orbit-vol-1']];
        profile.labels['comet-alt'] = 'Альбом';
        profile.labels.comet = 'Архив';
        profile.extraChapters['comet-alt'].push([1, 'Предисловие', 2]);
        if (repeatedIssue) {
          profile.extraChapters['orbit-vol-1'] = [
            [1, 'Спутник #1', 5],
            [256, 'Спутник #1', 260],
          ];
          profile.extraAliases.push(['local-orbit-vol-1-256', 'local-orbit-vol-1-1']);
        }
        return start + JSON.stringify(profile) + end;
      },
    );
    await route.fulfill({ response, body });
  });
  await page.goto('/');
  await expect(page.locator('#syncNow')).toHaveAttribute('data-state', 'ok');
  await page.locator('[data-mode="volumes"]').click();
  await expect(page.locator('#shelf h3')).toHaveText(['Орбита', 'Комета']);
  await page.waitForFunction(() => {
    const covers = [...document.querySelectorAll('#shelf img')];
    return (
      covers.length === 2 &&
      covers.every(
        (image) => image.complete && image.naturalWidth === 800 && image.naturalHeight === 1200,
      )
    );
  });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.querySelectorAll('#shelf img')].map((image) => image.decode()));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

export const volume = (page) =>
  page.getByRole('button', { name: 'Оглавление · Комета', exact: true });

export async function issueActions(page) {
  await volume(page).click();
  await page.locator('#contents').getByRole('button', { name: 'Действия · Comet #2' }).click();
  await expect(page.locator('#actions')).toHaveAccessibleName('Comet #2');
}
