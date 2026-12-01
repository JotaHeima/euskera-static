// Cola local de correcciones aplicadas que esperan su commit. Vive en
// localStorage: cada edición guarda primero la propuesta en D1 y añade aquí su
// id. Tras unos segundos sin editar, la cola se publica en un solo commit.
// Estados: pending → publishing → published (hasta ver el despliegue) | conflict.

export const AUTO_DELAY = 8000;
export const BATCH = 50;
// Una publicación interrumpida (pestaña cerrada) se reintenta; volver a aplicar
// es idempotente en el servidor.
const STALE_PUBLISHING = 90_000;
// Si el despliegue no aparece en este plazo, se deja de superponer el texto.
export const DEPLOY_TIMEOUT = 30 * 60_000;

export function parse(raw, now = Date.now()) {
  let items;
  try {
    items = JSON.parse(raw || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(items)) return [];
  return items
    .filter((i) => i && typeof i.id === 'string' && typeof i.target === 'string')
    .map((i) =>
      i.state === 'publishing' && now - (i.at ?? 0) > STALE_PUBLISHING
        ? { ...i, state: 'pending' }
        : i,
    )
    .filter((i) => i.state !== 'published' || now - (i.at ?? 0) < DEPLOY_TIMEOUT);
}

export function enqueue(items, row, now = Date.now()) {
  const { id, route, target, source, original, proposal } = row;
  return [
    ...items.filter((i) => i.id !== id),
    { id, route, target, source, original, proposal, state: 'pending', at: now },
  ];
}

export function remove(items, ids) {
  const set = new Set(ids);
  return items.filter((i) => !set.has(i.id));
}

// Siguiente tanda, en el orden en que se hicieron las ediciones: una segunda
// corrección del mismo fragmento parte del texto de la primera.
export function batch(items) {
  return items.filter((i) => i.state === 'pending').slice(0, BATCH).map((i) => i.id);
}

export function mark(items, ids, state, now = Date.now(), error = '') {
  const set = new Set(ids);
  return items.map((i) => (set.has(i.id) ? { ...i, state, at: now, error } : i));
}

// Respuesta de action=apply: applied (en Git), conflicted (otro cambio tocó el
// fragmento) y missing (descartada o sin propuesta en el servidor).
export function settle(items, result, now = Date.now()) {
  const state = new Map();
  for (const id of result.applied ?? []) state.set(id, ['published', '']);
  for (const id of result.conflicted ?? [])
    state.set(id, ['conflict', 'Otro cambio modificó este texto antes de publicarlo.']);
  for (const id of result.missing ?? [])
    state.set(id, ['conflict', 'La propuesta ya no está pendiente en el servidor.']);
  return items.map((i) => {
    const next = state.get(i.id);
    return next ? { ...i, state: next[0], error: next[1], at: now } : i;
  });
}

// Ids que ya aparecen en el catálogo desplegado: su texto lo pone el HTML.
export function deployed(items, ids) {
  const set = new Set(ids);
  return items.filter((i) => !(i.state === 'published' && set.has(i.id)));
}

// Entradas para superponer en la página mientras llega el despliegue.
export function overlay(items, route) {
  return items
    .filter((i) => i.route === route && i.state !== 'conflict')
    .map(({ id, route, target, source, original, proposal }) => ({
      id,
      route,
      target,
      source,
      original,
      proposal,
      local: true,
    }));
}

export function counts(items) {
  const c = { pending: 0, publishing: 0, published: 0, conflict: 0, total: items.length };
  for (const i of items) if (i.state in c) c[i.state]++;
  return c;
}
