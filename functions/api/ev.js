// POST /api/ev — обезличенные события воронки с сайта (визит, просмотр, корзина, оформление). Без cookie, IP и идентификаторов: только счётчики по дням.
import { db, localDate } from './db.js';
const TYPES = new Set(['visit', 'view', 'cart', 'checkout', 'step2']);
export async function ev({ request, env }) {
  const ok = new Response(null, { status: 204 });
  if (request.method !== 'POST') return ok;
  if (/bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit/i.test(request.headers.get('User-Agent') || '')) return ok;
  let b; try { b = await request.json(); } catch (e) { return ok; }
  const t = String(b && b.t || ''), pid = /^[a-z0-9-]{1,40}$/i.test(String(b.p || '')) && (t === 'view' || t === 'cart') ? String(b.p) : '';
  if (!TYPES.has(t)) return ok;
  try {
    const D = await db(env); if (!D) return ok;
    await D.prepare('INSERT INTO ev_daily (day, type, pid, n) VALUES (?, ?, ?, 1) ON CONFLICT(day, type, pid) DO UPDATE SET n = n + 1').bind(localDate(), t, pid).run();
  } catch (e) { }
  return ok;
}
