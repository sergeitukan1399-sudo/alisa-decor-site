// Витрина: главная, каталог, карточка, корзина, оформление заказа, контакты.
const { test, expect } = require('@playwright/test');
const { uid, phone, tomorrow, watchErrors, hideCookie, noHorizontalScroll, adminLogin } = require('./helpers');

test('главная открывается без ошибок, хиты и новинки — в один ряд', async ({ page }) => {
  const check = watchErrors(page);
  await page.goto('/#home');
  await hideCookie(page);
  await expect(page.locator('#app')).not.toBeEmpty();
  for (const sec of ['#hits', '#new']) {
    const row = page.locator(`${sec} .hs-row`);
    if (await row.count()) {
      const tops = await row.locator(':scope > *').evaluateAll(a => new Set(a.map(x => Math.round(x.getBoundingClientRect().top))).size);
      expect(tops, `${sec}: карточки в одну строку`).toBe(1);
    }
  }
  await noHorizontalScroll(page);
  check();
});

test('каталог берёт композиции из базы (/api/catalog)', async ({ page, request }) => {
  const r = await request.get('/api/catalog');
  expect(r.ok()).toBeTruthy();
  const j = await r.json();
  expect(Array.isArray(j.products)).toBeTruthy();
  expect(j.products.length).toBeGreaterThan(0);
  await page.goto('/#catalog');
  await expect(page.locator(`a[href="#product/${j.products[0].id}"]`).first()).toBeVisible();
  await noHorizontalScroll(page);
});

test('заказ: без даты не оформляется, с датой уходит и попадает в базу', async ({ page, request }) => {
  const check = watchErrors(page);
  const { products } = await (await request.get('/api/catalog')).json();
  await page.goto('/#product/' + products[0].id);
  await hideCookie(page);
  await page.$eval('#pForm', f => f.requestSubmit());
  await page.goto('/#checkout');
  const name = 'Тест ' + uid();
  await page.fill('#fName', name);
  await page.fill('#fPhone', phone());
  await page.click('#toS2');
  await page.click('#coForm button[type=submit]');
  await expect(page.locator('[data-f="date"] .err')).toBeVisible();
  await page.fill('#fDate', tomorrow());
  await page.selectOption('#fTime', { index: 2 });
  await page.selectOption('#fTown', { index: 1 });
  await page.fill('#fAddr', 'ул. Тестовая, 1');
  await page.check('#fConsent');
  await page.click('#coForm button[type=submit]');
  await expect(page).toHaveURL(/#(thanks|order)/, { timeout: 15000 });
  check();
  // заказ виден в админке
  await adminLogin(page);
  const r = await page.request.get('/api/admin/orders?status=all&q=' + encodeURIComponent(name));
  const j = await r.json();
  expect(j.orders.length, 'заказ сохранён в базе').toBe(1);
  expect(j.orders[0].event_date).toBe(tomorrow());
});

test('контакты: сообщение отправляется', async ({ page }) => {
  await page.goto('/#contacts');
  await hideCookie(page);
  await page.fill('#cgForm [name=name]', 'Тест ' + uid());
  await page.fill('#cgForm [name=phone]', phone());
  await page.fill('#cgForm [name=text]', 'Проверка формы');
  await page.click('.cg-btn');
  await expect(page.locator('#cgForm')).toContainText(/Спасибо|отправлено/i, { timeout: 15000 });
  await noHorizontalScroll(page);
});
