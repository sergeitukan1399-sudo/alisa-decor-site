// Публичные: GET /api/catalog — композиции из CRM для сайта; GET /api/img/<key> — фото, загруженные из админки.
import { db, json, seedCatalog, productOut } from './db.js';

export async function catalog({ request, env }) {
  let D = null; try { D = await db(env); } catch (e) { }
  if (!D) return json({ ok: true, products: null });
  await seedCatalog(D, env, new URL(request.url).origin);
  const rows = (await D.prepare('SELECT * FROM products WHERE active = 1 ORDER BY pop DESC, created_at DESC').all()).results || [];
  const seeded = await D.prepare("SELECT v FROM meta WHERE k = 'catalog_seeded'").first();
  return json({ ok: true, products: seeded ? rows.map(productOut) : null }, 200, { 'Cache-Control': 'public, max-age=30' });
}

export async function image({ request, env, ctx }) {
  const key = decodeURIComponent(new URL(request.url).pathname.replace(/^\/api\/img\//, ''));
  if (!/^[a-z0-9/_-]{4,90}\.(webp|jpg)$/i.test(key)) return new Response('', { status: 404 });
  const cache = caches.default;
  const hit = await cache.match(request); if (hit) return hit;
  let D = null; try { D = await db(env); } catch (e) { }
  if (!D) return new Response('', { status: 404 });
  const r = await D.prepare('SELECT type, data FROM images WHERE key = ?').bind(key).first();
  if (!r) return new Response('', { status: 404 });
  const res = new Response(new Uint8Array(r.data), { headers: { 'Content-Type': r.type, 'Cache-Control': 'public, max-age=31536000, immutable' } });
  ctx && ctx.waitUntil(cache.put(request, res.clone()));
  return res;
}
