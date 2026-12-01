import { publicar } from './_lib/publicar-correcciones.mjs';

const json = (data, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const uuid = (s) => typeof s === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);
const bounded = (s, max) => typeof s === 'string' && s.length <= max;
export async function onRequestPost({ request, env }) {
  if (request.headers.get('Origin') !== new URL(request.url).origin)
    return json({ error: 'Origen no permitido.' }, 403);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Petición inválida.' }, 400);
  }
  if (!body || typeof body !== 'object') return json({ error: 'Petición inválida.' }, 400);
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
