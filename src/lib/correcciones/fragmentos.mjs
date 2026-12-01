// Anclas semánticas en contenido interactivo; en HTML estático, ruta del elemento
// dentro de la página. El valor de origen también debe coincidir para traducir.
const excluded =
  'script,style,svg,template,noscript,textarea,select,[lang="eu"],[data-euskera],translation-editor,[contenteditable],astro-route-announcer';
function address(el) {
  const parts = [];
  while (el && el.localName !== 'body') {
    const anchor = el.getAttribute('data-correction-anchor');
    if (anchor) {
      parts.unshift('@' + encodeURIComponent(anchor));
      if (el.hasAttribute('data-correction-root')) {
        const owner = el.closest('[data-correction-owner]')?.getAttribute('data-correction-owner');
        if (owner) parts.unshift('@lesson:' + encodeURIComponent(owner));
        break;
      }
      const root = el.parentElement?.closest('[data-correction-root]');
      if (root) {
        el = root;
        continue;
      }
    } else {
      let n = 1;
      for (let sib = el.previousElementSibling; sib; sib = sib.previousElementSibling) {
        if (sib.localName === el.localName) n++;
      }
      parts.unshift(el.localName + ':' + n);
      if (el.localName === 'main') break;
    }
    el = el.parentElement;
  }
  return parts.join('/');
}

export function fragments(doc) {
  const result = [];
  const blocks = new Set();
  const walker = doc.createTreeWalker(doc.body, 4);
  for (let node; (node = walker.nextNode());) {
    const el = node.parentElement;
    const value = node.data.trim();
    if (!/\p{L}/u.test(value) || !el || el.closest(excluded)) continue;
    // Un párrafo puede contener cursivas, negritas o código dentro de una frase.
    const block = el.closest('.prose :is(p,li,th,td,h1,h2,h3,h4,h5,h6), .explain');
    if (block && !block.querySelector('a, button, input, ul, ol, [lang], [data-euskera]')) {
      if (blocks.has(block)) continue;
      blocks.add(block);
      const children = doc.createTreeWalker(block, 4);
      const nodes = [];
      while (children.nextNode()) nodes.push(children.currentNode);
      result.push({
        target: address(block) + '/phrase',
        value: block.textContent.trim(),
        nodes,
        el: block,
      });
      continue;
    }
    const siblings = [...el.childNodes].filter((n) => n.nodeType === 3 && n.data.trim());
    result.push({ target: address(el) + '/text:' + siblings.indexOf(node), value, node, el });
  }
  for (const el of doc.body.querySelectorAll('[placeholder],[title],[alt],[aria-label]')) {
    if (el.closest(excluded.replace('textarea,', ''))) continue;
    for (const attr of ['placeholder', 'title', 'alt', 'aria-label']) {
      const value = el.getAttribute(attr)?.trim();
      if (value && /\p{L}/u.test(value))
        result.push({ target: address(el) + '/' + attr, value, attr, el });
    }
  }
  return result;
}

export function effective(entries) {
  const map = new Map();
  for (const entry of entries) map.set(JSON.stringify([entry.target, entry.source]), entry);
  return [...map.values()];
}

// Conserva el marcado y los extremos comunes, incluso cuando una frase atraviesa
// varios nodos de énfasis. Sólo cambia data de los nodos de texto afectados.
export function replacements(fragment, value) {
  const nodes = fragment.nodes ?? [fragment.node];
  const old = nodes.map((n) => n.data).join('');
  const next = old.replace(fragment.value, () => value);
  let start = 0,
    tail = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start++;
  while (
    tail < old.length - start &&
    tail < next.length - start &&
    old[old.length - 1 - tail] === next[next.length - 1 - tail]
  )
    tail++;
  const end = old.length - tail;
  let offset = 0,
    inserted = false;
  return nodes.flatMap((node, i) => {
    const left = offset;
    offset += node.length;
    if (offset < start || (offset === start && i < nodes.length - 1) || left > end) return [];
    const prefix = node.data.slice(0, Math.max(0, start - left));
    const suffix = node.data.slice(Math.max(0, end - left));
    const middle = inserted ? '' : next.slice(start, next.length - tail);
    inserted = true;
    return [{ node, value: prefix + middle + suffix }];
  });
}

export function applyFragment(fragment, value) {
  if (fragment.attr) fragment.el.setAttribute(fragment.attr, value);
  else for (const edit of replacements(fragment, value)) edit.node.data = edit.value;
}
