import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { effective, fragments, replacements } from '../src/lib/correcciones/fragmentos.mjs';

export async function renderCorrecciones(directory, entries) {
  if (!entries.length) return;
  const { JSDOM } = await import('jsdom');
  for (const route of new Set(entries.map((e) => e.route))) {
    if (!/^\/is\/(?:[\w-]+\/)*$/.test(route)) throw Error('Ruta de corrección inválida');
    const file = join(directory, route, 'index.html');
    let html;
    try {
      html = await readFile(file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      throw e;
    }
    const dom = new JSDOM(html, { includeNodeLocations: true });
    const rows = effective(entries.filter((e) => e.route === route));
    const edits = [];
    for (const f of fragments(dom.window.document)) {
      const row = rows.find((r) => r.target === f.target && r.source === f.value);
      if (!row) continue;
      const escape = (s) =>
        s
          .replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;')
          .replaceAll('"', '&quot;');
      if (f.attr) {
        const loc = dom.nodeLocation(f.el)?.attrs?.[f.attr];
        if (loc) edits.push({ ...loc, escaped: f.attr + '="' + escape(row.proposal) + '"' });
      } else {
        for (const { node, value } of replacements(f, row.proposal)) {
          const loc = dom.nodeLocation(node);
          if (loc) edits.push({ ...loc, escaped: escape(value) });
        }
      }
    }
    for (const e of edits.sort((a, b) => b.startOffset - a.startOffset)) {
      html = html.slice(0, e.startOffset) + e.escaped + html.slice(e.endOffset);
    }
    await writeFile(file, html);
    dom.window.close();
  }
}
