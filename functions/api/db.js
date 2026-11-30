// Shared CRM helpers: D1 schema, phone normalisation, Telegram status sync.
// D1 binding: env.DB (wrangler.jsonc → d1_databases). Everything degrades gracefully if DB is missing.

export const STATUS = { new: 'Новый', accepted: 'Принят', done: 'Выполнен', cancel: 'Отменён' };
export const TG_LABEL = { accepted: '✅ Принят', done: '📦 Выполнен', cancel: '❌ Отменён' };
export const SOURCES = { site: 'Сайт', instagram: 'Instagram', whatsapp: 'WhatsApp', viber: 'Viber', telegram: 'Telegram', phone: 'Звонок', shop: 'В магазине', other: 'Другое' };

export const esc = s => String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
export const cut = (s, n) => String(s == null ? '' : s).slice(0, n);
export const json = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });
export const lei = n => Math.round(Number(n) || 0).toLocaleString('ru-RU').replace(/\s/g, ' ') + ' лей';

// +373XXXXXXXX for Moldovan numbers, otherwise "+digits".
export function normPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('373')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  if (d.length === 8) return '+373' + d;
  return d ? '+' + String(p).replace(/\D/g, '') : '';
}

export const nowIso = () => new Date().toISOString();
// "YYYY-MM-DD" in Chisinau time
export function localDate(d = new Date(), addDays = 0) {
  const x = new Date(d.getTime() + addDays * 864e5);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Chisinau', year: 'numeric', month: '2-digit', day: '2-digit' }).format(x);
}
export const whenRu = () => new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Chisinau', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    num TEXT, created_at TEXT NOT NULL, updated_at TEXT,
    source TEXT DEFAULT 'site', status TEXT DEFAULT 'new',
    name TEXT, phone TEXT, msgr TEXT,
    how TEXT, town TEXT, addr TEXT, pay TEXT,
    sum INTEGER DEFAULT 0, delivery_fee INTEGER,
    event_date TEXT, event_time TEXT,
    comment TEXT, note TEXT, items TEXT,
    tg_chat TEXT, tg_msg INTEGER, tg_text TEXT, tg_entities TEXT)`,
  `CREATE INDEX IF NOT EXISTS orders_status ON orders(status)`,
  `CREATE INDEX IF NOT EXISTS orders_date ON orders(event_date)`,
  `CREATE INDEX IF NOT EXISTS orders_phone ON orders(phone)`,
  `CREATE INDEX IF NOT EXISTS orders_tg ON orders(tg_chat, tg_msg)`,
  `CREATE TABLE IF NOT EXISTS order_log (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, at TEXT NOT NULL, who TEXT, text TEXT)`,
  `CREATE INDEX IF NOT EXISTS order_log_o ON order_log(order_id)`,
  `CREATE TABLE IF NOT EXISTS customers (phone TEXT PRIMARY KEY, name TEXT, note TEXT, created_at TEXT, updated_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY, cat TEXT, cats TEXT, name TEXT, sub TEXT, price INTEGER DEFAULT 0, items TEXT, photo TEXT,
    wish INTEGER DEFAULT 0, wph TEXT, recolor INTEGER DEFAULT 0, badge TEXT DEFAULT '', pop INTEGER DEFAULT 0,
    active INTEGER DEFAULT 1, created_at TEXT, updated_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS images (key TEXT PRIMARY KEY, type TEXT, data BLOB, created_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)`,
  `CREATE TABLE IF NOT EXISTS ev_daily (day TEXT NOT NULL, type TEXT NOT NULL, pid TEXT NOT NULL DEFAULT '', n INTEGER DEFAULT 0, PRIMARY KEY (day, type, pid))`,
  `CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, name TEXT, phone TEXT, text TEXT, done INTEGER DEFAULT 0, done_at TEXT)`,
];
let ready = null;
export async function db(env) {
  if (!env.DB) return null;
  if (!ready) ready = env.DB.batch(SCHEMA.map(q => env.DB.prepare(q))).then(() => true).catch(e => { ready = null; throw e; });
  await ready;
  return env.DB;
}

export async function upsertCustomer(D, phone, name) {
  if (!phone) return;
  const t = nowIso();
  await D.prepare(`INSERT INTO customers (phone, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)
    ON CONFLICT(phone) DO UPDATE SET name = COALESCE(NULLIF(excluded.name, ''), customers.name), updated_at = excluded.updated_at`).bind(phone, name || '', t).run();
}

export async function logOrder(D, id, who, text) {
  await D.prepare('INSERT INTO order_log (order_id, at, who, text) VALUES (?, ?, ?, ?)').bind(id, nowIso(), who || '', text).run();
}

export function tgMarkup(status) {
  if (status === 'new') return { inline_keyboard: [[{ text: '✅ Принят', callback_data: 'acc' }, { text: '❌ Отменён', callback_data: 'cancel' }]] };
  if (status === 'accepted') return { inline_keyboard: [[{ text: '📦 Выполнен', callback_data: 'done' }, { text: '❌ Отменён', callback_data: 'cancel' }]] };
  return { inline_keyboard: [] };
}

export const tgApi = (env, m, b) => {
  const token = (env.TG_TOKEN || '').trim();
  if (!token) return Promise.resolve({ ok: false, description: 'no token' });
  return fetch(`https://api.telegram.org/bot${token}/${m}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
    .then(r => r.json()).catch(() => ({ ok: false, description: 'network error' }));
};

// Re-render the order's Telegram message: original text + current status line + buttons.
export async function syncTelegram(env, o, who) {
  if (!o || !o.tg_chat || !o.tg_msg || !o.tg_text) return;
  let entities = [];
  try { entities = JSON.parse(o.tg_entities || '[]'); } catch (e) { }
  const text = o.status === 'new' ? o.tg_text : `${o.tg_text}\n\n${TG_LABEL[o.status]} — ${who || 'CRM'}, ${whenRu()}`;
  await tgApi(env, 'editMessageText', { chat_id: o.tg_chat, message_id: o.tg_msg, text, entities, disable_web_page_preview: true, reply_markup: tgMarkup(o.status) });
}

// Telegram text for an order row (used for site orders and manual ones).
export function orderTelegram(o, site) {
  const items = (() => { try { return JSON.parse(o.items || '[]'); } catch (e) { return []; } })();
  const pickup = o.how === 'pickup';
  const date = o.event_date ? new Date(o.event_date + 'T12:00:00Z').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', weekday: 'short', timeZone: 'UTC' }) : '';
  const head = o.source === 'site' ? `🎈 <b>Новый заказ №${esc(o.num)}</b>` : `📝 <b>Заказ №${esc(o.num)}</b> · ${esc(SOURCES[o.source] || o.source)} (добавлен вручную)`;
  const lines = [head, esc(whenRu()), ''];
  if (date) lines.push(`📅 <b>Нужен: ${esc(date)}${o.event_time && o.event_time !== 'Любое время' ? ', ' + esc(o.event_time) : ''}</b>`, '');
  lines.push(`👤 ${esc(o.name)}`, `📞 ${esc(o.phone)}`);
  if (o.msgr) lines.push(`💬 Связаться: ${esc(o.msgr)}`);
  lines.push('', '🛍 <b>Состав заказа:</b>');
  items.forEach((it, i) => {
    const nm = esc(cut(it.name, 120));
    lines.push(`${i + 1}. ${it.id && site ? `<a href="${site}#product/${esc(it.id)}">${nm}</a>` : nm}${it.qty ? ` — ${it.qty} шт.` : ''}${it.sum ? ', ' + lei(it.sum) : ''}` + (it.color && !/^как на фото$/i.test(it.color) ? `\n   Цвет: ${esc(it.color)}` : ''));
  });
  lines.push('', `💰 <b>Итого: ${lei(o.sum)}</b>` + (pickup ? '' : (o.delivery_fee ? ` + доставка ${lei(o.delivery_fee)}` : '\n   + доставка (стоимость уточнить)')), '');
  lines.push(pickup ? '🏠 Самовывоз — ул. Ленина, 143' : `🚚 Доставка: ${esc([o.town, o.addr].filter(Boolean).join(', '))}`);
  if (o.pay) lines.push(`💳 Оплата: ${o.pay === 'card' ? 'картой' : 'наличными'} ${pickup ? 'в магазине' : 'курьеру'}`);
  if (o.comment) lines.push('', `📝 Комментарий: «${esc(o.comment)}»`);
  return lines;
}

// ---- каталог
export const CATS = { birthday: 'День рождения', wedding: 'Свадьба', newborn: 'Выписка', jubilee: 'Юбилей', opening: 'Открытие', facade: 'Декор фасада', boy: 'Для мальчика', girl: 'Для девочки', him: 'Для него', her: 'Для неё', welcome: 'Welcome Zone', gender: 'Гендер-пати', christening: 'Крестины', box: 'Коробка-сюрприз', bubble: 'Bubble Box' };

// Первый запуск: переносим композиции, которые сейчас зашиты в сайт (catalog.json), в базу.
export async function seedCatalog(D, env, origin) {
  const f = await D.prepare("SELECT v FROM meta WHERE k = 'catalog_seeded'").first();
  if (f) return;
  try {
    const r = await env.ASSETS.fetch(new Request(origin + '/catalog.json'));
    if (!r.ok) return;
    const list = await r.json(), t = nowIso();
    await D.batch(list.map(p => D.prepare(`INSERT OR IGNORE INTO products (id, cat, cats, name, sub, price, items, photo, wish, wph, recolor, badge, pop, active, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`).bind(p.id, p.cat, JSON.stringify(p.cats || []), p.name, p.sub || '', p.price | 0, JSON.stringify(p.items || []), p.photo || '', p.wish ? 1 : 0, p.wph || '', p.recolor ? 1 : 0, p.badge || '', p.pop | 0, t, t)));
    await D.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('catalog_seeded', ?)").bind(t).run();
  } catch (e) { }
}
export function productOut(r) {
  const j = (v, d) => { try { return JSON.parse(v || '') || d; } catch (e) { return d; } };
  return { id: r.id, cat: r.cat, cats: j(r.cats, []), name: r.name, sub: r.sub || '', price: r.price | 0, items: j(r.items, []), photo: r.photo || '', wish: !!r.wish, wph: r.wph || '', recolor: !!r.recolor, badge: r.badge || '', pop: r.pop | 0, active: !!r.active, updated_at: r.updated_at };
}
