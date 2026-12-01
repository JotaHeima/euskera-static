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

test('sesión, cola persistente, resolución, aplicación por tandas y descarte', async () => {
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
    CORRECCIONES_CLAVE: 'clave-de-prueba',
    CORRECCIONES_RAMA: 'prueba',
    CORRECCIONES_GITHUB_TOKEN: 'test',
  };
  let cookie = '';
  const call = (action, fields = {}, origin = 'https://curso.test') =>
    onRequestPost({
      env,
      request: new Request('https://curso.test/api/correcciones', {
        method: 'POST',
        headers: { Origin: origin, Cookie: cookie },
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
    assert.equal((await call('apply', { ids: [crypto.randomUUID()] })).status, 401);
    assert.equal((await call('login', { password: 'incorrecta' })).status, 401);
    const login = await call('login', { password: env.CORRECCIONES_CLAVE });
    cookie = login.headers.get('Set-Cookie').split(';')[0];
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
