// Админка: вход, заказы и статусы, ручной заказ, композиции, статистика.
const { test, expect } = require('@playwright/test');
const path = require('path');
const { uid, phone, tomorrow, watchErrors, noHorizontalScroll, adminLogin } = require('./helpers');

test('неверный пароль не пускает', async ({ page }) => {
  await page.goto('/admin/');
  await page.fill('#lp', 'неверный');
  await page.click('#lf button');
  await expect(page.locator('#le')).toHaveText(/Неверный пароль/);
});

test('все разделы открываются без ошибок', async ({ page }) => {
  const check = watchErrors(page);
  await adminLogin(page);
  for (const h of ['orders', 'calendar', 'products', 'stats', 'clients', 'messages']) {
    await page.goto('/admin/#' + h);
    await expect(page.locator('#main h1')).toBeVisible();
    await noHorizontalScroll(page);
  }
  check();
});

test('ручной заказ: создаётся, принимается и выполняется', async ({ page }) => {
  const check = watchErrors(page);
  await adminLogin(page);
  await page.goto('/admin/#new');
  const name = 'Клиент ' + uid();
  await page.fill('#nName', name);
  await page.fill('#nPhone', phone());
  await page.fill('#nD', tomorrow());
  await page.locator('#nItems .rowit input').nth(0).fill('Тестовая композиция');
  await page.locator('#nItems .rowit input').nth(2).fill('750');
  await page.uncheck('#nTg');
  await page.uncheck('#nAcc');
  await page.click('#nSave');
  await expect(page).toHaveURL(/#order\/\d+/);
  await expect(page.locator('.sheet')).toContainText(name);
  await page.click('[data-to=accepted]');
  await expect(page.locator('.sheet h2 .st')).toHaveText('Принят');
  await page.click('[data-to=done]');
  await expect(page.locator('.sheet h2 .st')).toHaveText('Выполнен');
  check();
});

test('композиция: добавляется в админке и появляется на сайте', async ({ page, request }) => {
  test.skip(test.info().project.name === 'mobile', 'загрузка файла проверяется на компьютере');
  const check = watchErrors(page);
  await adminLogin(page);
  await page.goto('/admin/#product/new');
  await page.setInputFiles('#pfile', path.join(__dirname, '..', 'fixtures', 'composition.webp'));
  await expect(page.locator('#phb canvas')).toBeVisible();
  const title = 'Автотест ' + uid();
  await page.fill('#pn', title);
  await page.fill('#pp', '999');
  await page.selectOption('#pc', 'girl');
  await page.click('#psave');
  await expect(page).toHaveURL(/#products/);
  const j = await (await request.get('/api/catalog')).json();
  const p = j.products.find(x => x.name === title);
  expect(p, 'композиция есть в каталоге').toBeTruthy();
  const img = await request.get(p.photo);
  expect(img.ok(), 'фото открывается').toBeTruthy();
  // убираем за собой
  await page.goto('/admin/#product/' + p.id);
  page.once('dialog', d => d.accept());
  await page.click('#pdel');
  await expect(page).toHaveURL(/#products/);
  check();
});

test('статистика считается', async ({ page }) => {
  await adminLogin(page);
  await page.goto('/admin/#stats');
  await expect(page.locator('.kpis .stat')).toHaveCount(5);
  await expect(page.locator('#sch svg')).toBeVisible();
});
