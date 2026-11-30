# Alisa Decor & Balloons — интернет-магазин

Статический сайт (один index.html + img/). Публикуется на Vercel: https://alisa-decor.vercel.app

Демо-версия: названия, цены, фото и отзывы — примеры, заказы никуда не отправляются.

## Визуальная проверка перед правками

В папке `tools` лежит скрипт, который снимает 8 страниц на ширинах 390, 768 и 1440 и сравнивает их с эталоном.

```
cd tools
npm i && npx playwright install chromium
npm run baseline   # до правок
npm run check      # после правок: покажет, что изменилось, и горизонтальную прокрутку
```

Картинки отличий — в `tools/shots/diff`. Папки `shots` и `node_modules` в git не попадают.

## CRM (админка заказов)

- Адрес: `/admin/` — вход по паролю из секрета `ADMIN_PASSWORD` (Cloudflare → Worker → Settings → Variables and Secrets).
- База: Cloudflare D1 `alisa-crm` (binding `DB`), создаётся автоматически при деплое, таблицы — при первом запросе.
- Заказы с сайта и сообщения со страницы «Контакты» сохраняются в базу и уходят в Telegram; кнопки в Telegram и статусы в админке синхронизированы.
- Утренняя сводка в Telegram — cron `0 6 * * *` (08:00 зимой по Кишинёву).
- Диагностика: `GET /api/order` показывает, подключены ли DB, TG и ADMIN_PASSWORD.
