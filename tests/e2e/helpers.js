const { expect } = require('@playwright/test');
const PASS = 'test1234';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const phone = () => '+3736' + String(Math.floor(1e6 + Math.random() * 8e6)).slice(0, 7);
const tomorrow = () => { const d = new Date(Date.now() + 864e5); return d.toISOString().slice(0, 10); };

// Ошибки JS на странице проваливают тест
function watchErrors(page) {
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  return () => expect(errs, 'ошибки JavaScript на странице').toEqual([]);
}
async function hideCookie(page) {
  await page.evaluate(() => { const c = document.getElementById('cookie'); if (c) c.classList.add('hidden'); });
}
async function noHorizontalScroll(page) {
  const d = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(d, 'страница не должна съезжать вбок').toBeLessThanOrEqual(1);
}
async function adminLogin(page, who = 'Тест') {
  await page.goto('/admin/');
  await page.fill('#lw', who);
  await page.fill('#lp', PASS);
  await page.click('#lf button');
  await expect(page.locator('#main')).toBeVisible();
}
module.exports = { PASS, uid, phone, tomorrow, watchErrors, hideCookie, noHorizontalScroll, adminLogin };
