import { publicar } from './_lib/publicar-correcciones.mjs';

const json = (data, status = 200, extra = {}) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store', ...extra } });
const cookie = '__Host-corrector';
const encoder = new TextEncoder();
const uuid = (s) => typeof s === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
const bounded = (s, max) => typeof s === 'string' && s.length <= max;
async function signature(secret, expiry) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return [
    ...new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode('corrector/' + expiry))),
  ]
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('');
}
async function equal(a, b) {
  const hash = (s) => crypto.subtle.digest('SHA-256', encoder.encode(s));
  const [left, right] = await Promise.all([hash(a), hash(b)]);
  let diff = 0;
  const r = new Uint8Array(right);
  new Uint8Array(left).forEach((n, i) => {
    diff |= n ^ r[i];
  });
  return diff === 0;
}

export async function onRequestPost({ request, env }) {
  if (request.headers.get('Origin') !== new URL(request.url).origin)
    return json({ error: 'Origen no permitido.' }, 403);
  const secret = env.CORRECCIONES_CLAVE;
  if (!secret) return json({ error: 'El editor aún no está configurado.' }, 503);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Petición inválida.' }, 400);
  }
  if (!body || typeof body !== 'object') return json({ error: 'Petición inválida.' }, 400);
  const opts = '; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=';
  if (body.action === 'login') {
    if (!bounded(body.password, 512) || !(await equal(body.password, secret)))
      return json({ error: 'Clave incorrecta.' }, 401);
    const expires = String(Date.now() + 8 * 3600000);
    return json({ ok: true }, 200, {
      'Set-Cookie': cookie + '=' + expires + '.' + (await signature(secret, expires)) + opts + '28800',
    });
  }
  const session = (request.headers.get('Cookie') ?? '')
    .split(/;\s*/)
    .find((s) => s.startsWith(cookie + '='))
    ?.slice(cookie.length + 1);
  const [expiry, mac] = (session ?? '').split('.');
  if (!(Number(expiry) > Date.now()) || !mac || !(await equal(mac, await signature(secret, expiry))))
    return json({ error: 'Identifícate para corregir.' }, 401);
  if (body.action === 'session') return json({ ok: true });
  if (body.action === 'logout')
    return json({ ok: true }, 200, { 'Set-Cookie': cookie + '=' + opts + '0' });
  const db = env.JOLAS_DB ?? env.WAITLIST_DB;
  if (!db) return json({ error: 'Falta el enlace D1.' }, 503);
  try {
    if (body.action === 'save') {
      const { id, route, target, source, original, spanish, proposal, comment } = body;
      if (
        !uuid(id) ||
        !bounded(route, 500) ||
        !/^\/is\/(?:[\w-]+\/)*$/.test(route) ||
        !bounded(target, 2000) ||
        !target ||
        ![source, original, spanish, proposal, comment].every((v) => bounded(v, 12000)) ||
        !source.trim() ||
        !original.trim() ||
        proposal.trim() === original
      )
        return json({ error: 'Revisa el fragmento y la propuesta.' }, 400);
      const inserted = await db
        .prepare(
          'INSERT INTO correcciones(id,route,target,source,original,spanish,proposal,comment) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
        )
        .bind(id, route, target, source, original, spanish, proposal.trim(), comment)
        .run();
      if (!inserted.meta.changes) {
        const saved = await db
          .prepare(
            'SELECT id FROM correcciones WHERE id=? AND route=? AND target=? AND original=? AND proposal=? AND comment=?',
          )
          .bind(id, route, target, original, proposal.trim(), comment)
          .all();
        if (!saved.results.length)
          return json({ error: 'Ya se recibió otra versión. Consúltala en Revisar propuestas.' }, 409);
      }
      return json({ ok: true });
    }
    if (body.action === 'list') {
      const { results } = await db
        .prepare("SELECT * FROM correcciones WHERE status IN ('pending','applying') ORDER BY created,id")
        .all();
      return json({ rows: results });
    }
    if (
      body.action === 'resolve' &&
      uuid(body.id) &&
      bounded(body.proposal, 12000) &&
      body.proposal.trim()
    ) {
      const r = await db
        .prepare("UPDATE correcciones SET proposal=? WHERE id=? AND status='pending' AND original<>?")
        .bind(body.proposal.trim(), body.id, body.proposal.trim())
        .run();
      return r.meta.changes
        ? json({ ok: true })
        : json({ error: 'La propuesta ha cambiado o coincide con el original.' }, 409);
    }
    const ids = body.ids;
    if (
      !['apply', 'discard'].includes(body.action) ||
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 50 ||
      !ids.every(uuid)
    )
      return json({ error: 'Selecciona entre 1 y 50 propuestas.' }, 400);
    const slots = ids.map(() => '?').join(',');
    if (body.action === 'discard') {
      const r = await db
        .prepare(
          "UPDATE correcciones SET status='discarded' WHERE status='pending' AND id IN (" + slots + ')',
        )
        .bind(...ids)
        .run();
      return json({ count: r.meta.changes });
    }
    if (!env.CORRECCIONES_GITHUB_TOKEN || !env.CORRECCIONES_RAMA)
      return json({ error: 'Falta configurar la publicación en GitHub.' }, 503);
    const claim = await db
      .prepare(
        "UPDATE correcciones SET status='applying' WHERE status IN ('pending','applying') AND proposal<>'' AND id IN (" +
          slots +
          ') RETURNING *',
      )
      .bind(...ids)
      .all();
    if (!claim.results.length)
      return json({ error: 'Las marcas necesitan una corrección antes de aplicarse.' }, 409);
    const { applied, conflicts } = await publicar(env, claim.results);
    const updates = [...applied.map((id) => ['applied', id]), ...conflicts.map((id) => ['pending', id])];
    await db.batch(
      updates.map(([state, id]) =>
        db.prepare("UPDATE correcciones SET status=? WHERE id=? AND status='applying'").bind(state, id),
      ),
    );
    return json({ count: applied.length, conflicts: conflicts.length });
  } catch (e) {
    return json(
      {
        error:
          body.action === 'apply'
            ? 'Aplicación pendiente. Comprueba GitHub, la rama y el token, y reintenta.'
            : 'No se pudo acceder a las propuestas. Comprueba la tabla D1.',
      },
      503,
    );
  }
}
