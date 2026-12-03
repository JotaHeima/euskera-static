const endpoint =
  'https://api.github.com/repos/JotaHeima/euskera-static/contents/src/data/correcciones-is.json';

export async function publicar(env, rows, send = fetch) {
  if (!env.CORRECCIONES_GITHUB_TOKEN || !env.CORRECCIONES_RAMA)
    throw Error('Configura el token de GitHub y la rama de publicación.');
  const headers = {
    Authorization: 'Bearer ' + env.CORRECCIONES_GITHUB_TOKEN,
    'User-Agent': 'euskera-static',
    Accept: 'application/vnd.github+json',
  };
  const branch = env.CORRECCIONES_RAMA;
  const read = await send(endpoint + '?ref=' + encodeURIComponent(branch), { headers });
  if (!read.ok) throw Error('No se pudo leer el catálogo en la rama configurada.');
  const file = await read.json();
  const sha = file.sha;
  let content = file.content;
  // Contents API omite el contenido al superar 1 MiB. El blob identifica
  // exactamente la versión a la que se aplicará la escritura condicional.
  if (file.encoding === 'none') {
    const blob = await send('https://api.github.com/repos/JotaHeima/euskera-static/git/blobs/' + sha, {
      headers,
    });
    if (!blob.ok) throw Error('No se pudo leer el catálogo de correcciones.');
    content = (await blob.json()).content;
  }
  const catalog = JSON.parse(
    new TextDecoder().decode(Uint8Array.from(atob(content), (c) => c.charCodeAt(0))),
  );
  const applied = [],
    conflicts = [];
  let changed = false;
  for (const row of rows) {
    if (catalog.some((e) => e.id === row.id)) {
      applied.push(row.id);
      continue;
    }
    const current = catalog.findLast(
      (e) => e.route === row.route && e.target === row.target && e.source === row.source,
    );
    if ((current?.proposal ?? row.source) !== row.original) {
      conflicts.push(row.id);
      continue;
    }
    const { id, route, target, source, proposal } = row;
    catalog.push({ id, route, target, source, proposal });
    applied.push(id);
    changed = true;
  }
  if (changed) {
    const bytes = new TextEncoder().encode(JSON.stringify(catalog, null, 2) + '\n');
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const write = await send(endpoint, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        branch,
        sha,
        message: 'Aplicar correcciones de traducción islandesa',
        content: btoa(binary),
      }),
    });
    if (!write.ok)
      throw Error('No se confirmó el commit. Reintenta la aplicación para reconciliar el estado.');
  }
  return { applied, conflicts };
}
