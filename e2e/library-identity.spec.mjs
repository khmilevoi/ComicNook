import { books, expect, test } from './fixtures.mjs';

test.use({ serviceWorkers: 'allow' });

test('при смене вида и сортировки остаются те же карточки, кнопки и обложки', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'На плате', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await expect(page.locator('#syncNow')).toHaveAttribute('data-state', 'ok');
  const updates = await page.locator('#shelf').evaluateHandle((shelf) => {
    const order = [];
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        if (change.attributeName === 'hidden') order.push('visibility');
        if (change.addedNodes.length) order.push('insert');
      }
    });
    observer.observe(shelf, { attributes: true, childList: true });
    return { order, observer };
  });
  await page.locator('[data-mode="volumes"]').click();
  const titles = books.map((book) => book.title);
  const shelf = page.locator('#shelf');
  await expect(shelf.locator('article h3')).toHaveText(titles);
  const order = await updates.evaluate(({ order, observer }) => {
    observer.disconnect();
    return order;
  });
  await updates.dispose();
  expect(order).toContain('insert');
  expect(order[0]).toBe('visibility');
  await expect(shelf.locator('article .more')).toHaveCount(books.length);
  await expect(shelf.locator('article .cover img')).toHaveCount(books.length);
  await expect(shelf).toHaveClass('list');
  await expect(page.locator('[data-view="list"]')).toHaveAttribute('aria-pressed', 'true');
  const original = await page.evaluateHandle(() =>
    Array.from(document.querySelectorAll('#shelf article'), (node) => ({
      node,
      button: node.querySelector('.more'),
      cover: node.querySelector('.cover'),
      image: node.querySelector('img'),
    })),
  );
  async function checkCards() {
    expect(
      await original.evaluate((entries) =>
        entries.map(({ node, button, cover, image }) =>
          node.isConnected &&
          node.querySelector('.more') === button &&
          node.querySelector('.cover') === cover &&
          node.querySelector('img') === image
            ? node.querySelector('h3').textContent
            : null,
        ),
      ),
    ).toEqual(titles);
  }
  await page.getByRole('button', { name: 'Сетка' }).click();
  await expect(page.locator('[data-view="grid"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(shelf).not.toHaveClass(/\blist\b/);
  await checkCards();
  await page.locator('#order').selectOption('name');
  await expect(page.locator('#orderText')).toHaveText('По названию');
  await expect(shelf.locator('article h3')).toHaveText([titles[2], titles[1], titles[0]]);
  await checkCards();
  await original.dispose();
});
