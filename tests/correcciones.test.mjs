import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { fragments, applyFragment } from '../src/lib/correcciones/fragmentos.mjs';
import { renderCorrecciones } from '../scripts/render-correcciones.mjs';
import { onRequestPost } from '../functions/api/correcciones.js';
import { publicar } from '../functions/api/_lib/publicar-correcciones.mjs';
import * as cola from '../src/lib/correcciones/cola.mjs';

test('una frase con énfasis admite edición por contexto y se publica ya traducida en HTML estático', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'correcciones-'));
  try {
    await mkdir(join(dir, 'is'));
    const html = '<main class="prose"><p>Gott <em>kvöld</em>!</p><p>Gott <em>kvöld</em>!</p></main>';
    const doc = new JSDOM(html).window.document;
    const f = fragments(doc)[1];
    assert.equal(f.value, 'Gott kvöld!');
    const correction = { route: '/is/', target: f.target, source: f.value, proposal: 'Halló <Jón>!' };
    applyFragment(f, correction.proposal);
    assert.deepEqual(
      [...doc.querySelectorAll('p')].map((p) => p.textContent),
      ['Gott kvöld!', 'Halló <Jón>!'],
    );
    const file = join(dir, 'is', 'index.html');
    await writeFile(file, html);
    await renderCorrecciones(dir, [correction]);
    const built = new JSDOM(await readFile(file, 'utf8')).window.document;
    assert.equal(built.querySelector('main').innerHTML, doc.querySelector('main').innerHTML);
    await writeFile(file, html.replaceAll('Gott', 'Annað'));
    await renderCorrecciones(dir, [correction]);
    assert.match(await readFile(file, 'utf8'), /Annað/);
    assert.doesNotMatch(await readFile(file, 'utf8'), /Halló/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('cola persistente, resolución, aplicación por tandas y descarte', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'corrector-db-'));
  const file = join(dir, 'db.sqlite');
  let sqlite = new DatabaseSync(file);
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          const statement = sqlite.prepare(sql);
          return {
            run: () => ({ meta: statement.run(...args) }),
            all: () => ({ results: statement.all(...args) }),
          };
        },
        all: () => ({ results: sqlite.prepare(sql).all() }),
      };
    },
    batch: async (statements) => statements.map((s) => s.run()),
  };
  const env = {
    WAITLIST_DB: db,
    CORRECCIONES_RAMA: 'prueba',
    CORRECCIONES_GITHUB_TOKEN: 'test',
  };
  const call = (action, fields = {}, origin = 'https://curso.test') =>
    onRequestPost({
      env,
      request: new Request('https://curso.test/api/correcciones', {
        method: 'POST',
        headers: origin ? { Origin: origin } : {},
        body: JSON.stringify({ action, ...fields }),
      }),
    });
  const previous = globalThis.fetch;
  let content = [],
    writes = 0;
  globalThis.fetch = async (_url, options) => {
    if (options.method === 'PUT') {
      writes++;
      content = JSON.parse(Buffer.from(JSON.parse(options.body).content, 'base64').toString('utf8'));
      return Response.json({});
    }
    return Response.json({
      sha: 'prueba',
      content: Buffer.from(JSON.stringify(content)).toString('base64'),
    });
  };
  try {
    sqlite.exec(readFileSync(new URL('../schema-correcciones.sql', import.meta.url), 'utf8'));
    const initial = await call('list');
    assert.equal(initial.status, 200);
    assert.equal(initial.headers.get('Set-Cookie'), null);
    assert.deepEqual(await initial.json(), { rows: [] });
    assert.equal((await call('apply', { ids: [crypto.randomUUID()] }, null)).status, 403);
    assert.equal((await call('list', {}, 'https://otro.test')).status, 403);
    const row = {
      id: crypto.randomUUID(),
      route: '/is/a1/',
      target: '@exercise:1/prompt',
      source: 'Fyrst',
      original: 'Fyrst',
      spanish: 'Primero',
      proposal: '',
      comment: 'Revisar el matiz',
    };
    const other = {
      ...row,
      id: crypto.randomUUID(),
      target: '@exercise:2/prompt',
      proposal: 'Halló Ása',
    };
    const third = { ...row, id: crypto.randomUUID(), proposal: 'Otro' };
    for (const r of [row, other, third, row]) assert.equal((await call('save', r)).status, 200);
    sqlite.close();
    sqlite = new DatabaseSync(file);
    assert.equal((await (await call('list')).json()).rows.length, 3);
    assert.equal((await call('apply', { ids: [row.id] })).status, 409);
    assert.equal((await call('resolve', { id: row.id, proposal: 'Fyrsta' })).status, 200);
    assert.equal((await (await call('discard', { ids: [third.id] })).json()).count, 1);
    assert.equal((await (await call('apply', { ids: [row.id, other.id] })).json()).count, 2);
    assert.equal(writes, 1);
    assert.equal(content.find((r) => r.id === other.id).proposal, 'Halló Ása');
    // Simula pérdida de la confirmación D1 tras el commit.
    sqlite.prepare("UPDATE correcciones SET status='applying' WHERE id=?").run(row.id);
    assert.equal((await (await call('apply', { ids: [row.id] })).json()).count, 1);
    assert.equal(writes, 1);
    assert.equal((await (await call('list')).json()).rows.length, 0);
    const result = await publicar(
      env,
      [{ ...other, id: crypto.randomUUID(), proposal: 'Nuevo' }],
      globalThis.fetch,
    );
    assert.equal(result.conflicts.length, 1);
    assert.equal(writes, 1);
  } finally {
    globalThis.fetch = previous;
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('una opción mantiene su identidad tras barajar y sólo recibe la corrección de su ejercicio', () => {
  const option = (n) => '<li><button data-correction-anchor="option:' + n + '">Halló</button></li>';
  const question = (id, options) =>
    '<div data-correction-root data-correction-anchor="exercise:' +
    id +
    '"><ul>' +
    options.map(option).join('') +
    '</ul></div>';
  const page = (html) => fragments(new JSDOM(html).window.document);
  const original = page(question('a', [0, 1]) + question('b', [0, 1]));
  const shuffled = page(question('b', [1, 0]) + question('a', [1, 0]));
  const targets = shuffled.filter(
    (f) => f.target === original[1].target && f.value === original[1].value,
  );
  assert.equal(targets.length, 1);
  applyFragment(targets[0], 'Góðan dag');
  assert.deepEqual(
    shuffled.map((f) => f.node.data),
    ['Halló', 'Halló', 'Góðan dag', 'Halló'],
  );
});


function harness() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../schema-correcciones.sql', import.meta.url), 'utf8'));
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          const statement = sqlite.prepare(sql);
          return {
            run: () => ({ meta: statement.run(...args) }),
            all: () => ({ results: statement.all(...args) }),
          };
        },
        all: () => ({ results: sqlite.prepare(sql).all() }),
      };
    },
    batch: async (statements) => statements.map((s) => s.run()),
  };
  const env = { WAITLIST_DB: db, CORRECCIONES_RAMA: 'prueba', CORRECCIONES_GITHUB_TOKEN: 'test' };
  const call = async (action, fields = {}) =>
    onRequestPost({
      env,
      request: new Request('https://curso.test/api/correcciones', {
        method: 'POST',
        headers: { Origin: 'https://curso.test' },
        body: JSON.stringify({ action, ...fields }),
      }),
    });
  return { sqlite, call };
}

test('una tanda publica en un solo commit, en orden de edición, y devuelve el estado de cada id', async () => {
  const { sqlite, call } = harness();
  const previous = globalThis.fetch;
  let content = [],
    writes = 0;
  globalThis.fetch = async (_url, options) => {
    if (options.method === 'PUT') {
      writes++;
      content = JSON.parse(Buffer.from(JSON.parse(options.body).content, 'base64').toString('utf8'));
      return Response.json({});
    }
    return Response.json({ sha: 's', content: Buffer.from(JSON.stringify(content)).toString('base64') });
  };
  try {
    const base = { route: '/is/a1/', target: '@title:x/text:0', source: 'Halló', spanish: 'Hola', comment: '' };
    // Dos correcciones seguidas del mismo fragmento: la segunda parte de la primera.
    const first = { ...base, id: crypto.randomUUID(), original: 'Halló', proposal: 'Halló!' };
    const second = { ...base, id: crypto.randomUUID(), original: 'Halló!', proposal: 'Halló þú!' };
    const stale = { ...base, id: crypto.randomUUID(), target: '@title:y/text:0', original: 'Annað', proposal: 'X' };
    const flag = { ...base, id: crypto.randomUUID(), target: '@title:z/text:0', original: 'Halló', proposal: '' };
    // Filas guardadas en otro orden (p. ej. desde otro dispositivo): manda el de la petición.
    for (const r of [second, first, stale, flag]) assert.equal((await call('save', r)).status, 200);
    // El catálogo ya tiene otro texto para el fragmento de «stale».
    content = [{ id: 'previa', route: '/is/a1/', target: stale.target, source: 'Halló', proposal: 'Hæ' }];
    const ids = [first.id, second.id, stale.id, flag.id];
    const data = await (await call('apply', { ids })).json();
    assert.deepEqual(data.applied, [first.id, second.id]);
    assert.deepEqual(data.conflicted, [stale.id]);
    assert.deepEqual(data.missing, [flag.id]);
    assert.equal(data.count, 2);
    assert.equal(writes, 1);
    assert.deepEqual(
      content.filter((e) => e.target === base.target).map((e) => e.proposal),
      ['Halló!', 'Halló þú!'],
    );
    // Repetir la petición (respuesta perdida) confirma sin otro commit.
    const again = await (await call('apply', { ids: [first.id, second.id] })).json();
    assert.deepEqual(again.applied.sort(), [first.id, second.id].sort());
    assert.equal(writes, 1);
    // El conflicto vuelve a pendiente y se puede descartar.
    assert.equal((await (await call('discard', { ids: [stale.id] })).json()).count, 1);
    assert.equal((await call('apply', { ids: Array.from({ length: 51 }, () => crypto.randomUUID()) })).status, 400);
  } finally {
    globalThis.fetch = previous;
    sqlite.close();
  }
});

test('cola local: pendiente → publicando → publicado/conflicto → desplegado', () => {
  const now = 1_000_000;
  const row = (n, extra = {}) => ({
    id: 'id' + n,
    route: '/is/a1/',
    target: 't' + n,
    source: 's' + n,
    original: 'o' + n,
    proposal: 'p' + n,
    ...extra,
  });
  let items = [];
  for (let n = 0; n < 53; n++) items = cola.enqueue(items, row(n), now);
  assert.equal(cola.counts(items).pending, 53);
  const ids = cola.batch(items);
  assert.equal(ids.length, cola.BATCH);
  assert.equal(ids[0], 'id0');
  items = cola.mark(items, ids, 'publishing', now);
  // Una pestaña cerrada a mitad de publicación vuelve a pendiente al recargar.
  assert.equal(cola.counts(cola.parse(JSON.stringify(items), now + 1000)).publishing, 50);
  assert.equal(cola.counts(cola.parse(JSON.stringify(items), now + 120_000)).pending, 53);
  items = cola.settle(items, { applied: ids.slice(0, 48), conflicted: ['id48'], missing: ['id49'] }, now);
  assert.deepEqual(cola.counts(items), { pending: 3, publishing: 0, published: 48, conflict: 2, total: 53 });
  assert.match(items.find((i) => i.id === 'id48').error, /Otro cambio/);
  // La superposición incluye lo publicado y lo pendiente de esta página, no los conflictos.
  const overlay = cola.overlay(items, '/is/a1/');
  assert.equal(overlay.length, 51);
  assert.ok(overlay.every((e) => e.local && e.original));
  assert.equal(cola.overlay(items, '/is/a2/').length, 0);
  items = cola.deployed(items, ['id0', 'id1', 'id50']);
  assert.equal(cola.counts(items).published, 46);
  assert.equal(cola.counts(items).pending, 3);
  // Lo publicado que nunca se ve desplegado deja de superponerse.
  assert.equal(cola.counts(cola.parse(JSON.stringify(items), now + cola.DEPLOY_TIMEOUT + 1)).published, 0);
  assert.deepEqual(cola.parse('no es json'), []);
  // El orden de D1 manda en la tanda.
  assert.deepEqual(cola.batch(items, ['id52', 'id51', 'id0']), ['id52', 'id51']);
  assert.equal(cola.remove(items, ['id50']).length, items.length - 1);
});

test('el euskera sin marcar no se ofrece para editar: igual que en la versión española', async () => {
  const { window } = new JSDOM(`<main>
    <script type="application/json" id="correction-exercises">${JSON.stringify([
      { id: 'mc', prompt: '¿Cómo saludas?', options: ['Egun on', 'Agur'] },
      { id: 'fc', cards: [{ eu: 'Kaixo', es: 'Hola' }] },
    ])}</script>
    <div data-correction-root data-correction-anchor="exercise:mc">
      <p data-correction-anchor="prompt">Hvernig heilsarðu?</p>
      <button data-option-index="0" data-correction-anchor="option:0">Egun on</button>
      <button data-option-index="1" data-correction-anchor="option:1">Agur</button>
    </div>
    <div data-correction-root data-correction-anchor="exercise:fc"><span data-correction-anchor="card:Kaixo">Halló</span></div>
    <div class="prose"><table><tr><td><em>Egun on</em></td><td>Góðan morgun</td></tr></table>
    <p><em>Egun on</em> merkir „góðan dag“.</p></div>
  </main>`);
  const saved = { HTMLElement: globalThis.HTMLElement, customElements: globalThis.customElements, document: globalThis.document };
  Object.assign(globalThis, { HTMLElement: window.HTMLElement, customElements: window.customElements, document: window.document });
  try {
    await import('../src/components/correcciones/editor.js');
    const Editor = window.customElements.get('translation-editor');
    const items = fragments(window.document);
    // Referencia española de la página (mismos destinos, texto en español).
    const page = new Map([
      [items.find((f) => f.value === 'Góðan morgun').target, 'Buenos días'],
      [items.find((f) => f.value === 'Egun on' && f.el.closest('td')).target, 'Egun on'],
      [items.find((f) => f.value.startsWith('Egun on merkir')).target, 'Egun on significa «buen día».'],
    ]);
    const ctx = Object.assign(Object.create(Editor.prototype), { refData: { page, bank: null } });
    assert.deepEqual(
      items.map((f) => [f.value, !ctx.untranslated(f)]),
      [
        ['Hvernig heilsarðu?', true],
        ['Egun on', false], // opción en euskera
        ['Agur', false],
        ['Halló', true], // cara traducida de la tarjeta
        ['Egun on', false], // columna vasca de la tabla
        ['Góðan morgun', true],
        ['Egun on merkir „góðan dag“.', true],
      ],
    );
    // Sobre la cursiva vasca de una frase islandesa no se ofrece la frase.
    const phrase = items.find((f) => f.nodes);
    assert.equal(ctx.inlineBasque(phrase, phrase.el.querySelector('em')), true);
    assert.equal(ctx.inlineBasque(phrase, phrase.el), false);
  } finally {
    Object.assign(globalThis, saved);
  }
});

test('la cola se sincroniza con lo guardado en D1 (memoria entre dispositivos y URLs)', () => {
  const row = (id, extra = {}) => ({
    id,
    route: '/is/a1/',
    target: 't' + id,
    source: 's',
    original: 'o',
    proposal: 'p' + id,
    status: 'pending',
    ...extra,
  });
  let items = cola.enqueue([], row('local'), 1);
  items = cola.enqueue(items, row('borrado'), 1);
  items = cola.mark(items, ['publicado'], 'published');
  items = [...items, { ...row('publicado'), state: 'published', at: 1 }];
  items = cola.merge(items, [
    row('local', { proposal: 'revisado' }),
    row('otro'), // guardado desde otro dispositivo
    row('marca', { proposal: '' }), // marca para revisar: no se publica
    row('atascado', { status: 'applying' }),
  ]);
  assert.deepEqual(
    items.map((i) => [i.id, i.state, i.proposal]),
    [
      ['local', 'pending', 'revisado'],
      ['publicado', 'published', 'ppublicado'],
      ['otro', 'pending', 'potro'],
      ['atascado', 'pending', 'patascado'],
    ],
  );
});
