import { fragments, effective, applyFragment } from '../../lib/correcciones/fragmentos.mjs';
import * as cola from '../../lib/correcciones/cola.mjs';

const MODE_KEY = 'correcciones-is-activas';
const QUEUE_KEY = 'correcciones-is-cola';
const LONG_PRESS = 450;
// Textos que no son traducción islandesa: euskera, nombres de otros idiomas,
// campos de escritura y el propio editor.
const SKIP =
  'translation-editor,[data-euskera],[lang]:not([lang="is"]),[contenteditable],textarea:not([placeholder]),select';
const INTERACTIVE = 'a,button,summary,label,[role=button],[role=option],[role=tab],input';
const KINDS = {
  option: 'Opción',
  card: 'Tarjeta',
  pair: 'Pareja',
  prompt: 'Enunciado',
  explanation: 'Explicación',
  title: 'Título',
  task: 'Tarea',
  model: 'Modelo',
};
const ATTRS = { placeholder: 'Marcador', title: 'Título emergente', alt: 'Texto alternativo', 'aria-label': 'Etiqueta accesible' };

const storage = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      /* Sin almacenamiento: la cola dura lo que la página. */
    }
  },
};

async function api(action, fields = {}) {
  const response = await fetch('/api/correcciones', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...fields }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'El servicio de correcciones no está disponible.');
  return data;
}

function rangeOf(f) {
  if (f.attr) return null;
  const range = document.createRange();
  if (f.node) range.selectNodeContents(f.node);
  else {
    const last = f.nodes[f.nodes.length - 1];
    range.setStart(f.nodes[0], 0);
    range.setEnd(last, last.length);
  }
  return range;
}

function rectsOf(f) {
  const range = rangeOf(f);
  const list = range ? [...range.getClientRects()] : [f.el.getBoundingClientRect()];
  return list.filter((r) => r.width > 0 && r.height > 0);
}

function union(rects) {
  const r = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const x of rects) {
    r.left = Math.min(r.left, x.left);
    r.top = Math.min(r.top, x.top);
    r.right = Math.max(r.right, x.right);
    r.bottom = Math.max(r.bottom, x.bottom);
  }
  return r;
}

const inside = (r, x, y, pad = 3) =>
  x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
const clamp = (v, min, max) => Math.max(min, Math.min(v, max));
const normalRoute = (path) => path.replace(/\/?$/, '/');
const short = (s, n = 90) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function visible(f) {
  const el = f.el;
  if (!el.isConnected || el.closest('[inert],[hidden]')) return false;
  if (
    el.checkVisibility &&
    !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true })
  )
    return false;
  if (f.attr && f.attr !== 'placeholder' && f.attr !== 'alt' && !el.matches(INTERACTIVE + ',img'))
    return false;
  return rectsOf(f).some((r) => r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth);
}

class TranslationEditor extends HTMLElement {
  q(selector) {
    return this.querySelector(selector);
  }

  connectedCallback() {
    this.life = new AbortController();
    this.route = normalRoute(this.dataset.route || location.pathname);
    this.built = JSON.parse(this.dataset.entries || '[]');
    this.queue = cola.parse(storage.get(QUEUE_KEY));
    // Lo que ya está en el HTML desplegado deja de necesitar la superposición.
    this.queue = cola.deployed(this.queue, this.built.map((e) => e.id));
    this.local = cola.overlay(this.queue, this.route);
    this.entries = effective([...this.built, ...this.local]);
    this.saveQueue();
    this.enabled = false;
    this.items = [];
    this.byEl = new Map();
    this.ui = {
      toggle: this.q('[data-action=toggle]'),
      count: this.q('[data-action=queue]'),
      publish: this.q('.cor-publish'),
      edit: this.q('.cor-edit'),
      box: this.q('.cor-box'),
      pop: this.q('.cor-pop'),
      panel: this.q('.cor-queue'),
      toast: this.q('[data-toast]'),
    };
    const on = (el, name, fn, opts = {}) =>
      el.addEventListener(name, fn, { signal: this.life.signal, ...opts });

    on(this, 'click', (e) => {
      const button = e.target.closest('[data-action]');
      if (!button) return;
      const action = button.dataset.action;
      if (action === 'toggle') this.mode(!this.enabled);
      else if (action === 'queue') this.panel(this.ui.panel.hidden);
      else if (action === 'close-queue') this.panel(false);
      else if (action === 'publish') this.publish();
      else if (action === 'edit' && this.hovered) this.open(this.hovered);
      else if (action === 'cancel') this.close();
    });
    // El botón de editar no roba el foco al ejercicio.
    on(this.ui.edit, 'pointerdown', (e) => e.preventDefault());
    on(this.ui.edit, 'pointerenter', () => clearTimeout(this.hideTimer));
    on(this.ui.edit, 'pointerleave', (e) => e.pointerType === 'mouse' && this.hideSoon());
    on(this.ui.pop, 'submit', (e) => {
      e.preventDefault();
      this.save(e.submitter?.value === 'flag' ? 'flag' : 'apply');
    });
    // Nada de lo que se teclea en el editor llega a la lección.
    for (const type of ['keydown', 'keyup', 'keypress'])
      on(this.ui.pop, type, (e) => {
        e.stopPropagation();
        if (type === 'keydown') this.popKey(e);
      });
    on(this.ui.panel, 'keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') this.panel(false, true);
    });
    on(this.ui.pop.elements.proposal, 'input', () => this.grow());

    on(document, 'pointermove', (e) => this.pointerMove(e), { passive: true });
    on(document, 'pointerdown', (e) => this.pointerDown(e), { capture: true });
    on(document, 'pointerup', () => this.pointerEnd(), { capture: true });
    on(document, 'pointercancel', () => this.pointerEnd(true), { capture: true });
    on(document, 'click', (e) => this.swallow(e), { capture: true });
    on(document, 'contextmenu', (e) => this.longPressed && e.preventDefault(), { capture: true });
    on(document, 'keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!this.ui.pop.hidden) this.close();
      else if (!this.ui.panel.hidden) this.panel(false, true);
      else this.hide();
    });
    on(window, 'scroll', () => this.reposition(), { passive: true, capture: true });
    on(window, 'resize', () => this.reposition());
    if (window.visualViewport) {
      on(visualViewport, 'resize', () => this.reposition());
      on(visualViewport, 'scroll', () => this.reposition());
    }
    on(window, 'storage', (e) => {
      if (e.key !== QUEUE_KEY) return;
      this.queue = cola.parse(e.newValue);
      this.renderQueue();
    });
    on(document, 'visibilitychange', () => {
      if (document.visibilityState === 'visible') this.scheduleCheck(2000);
    });

    this.observer = new MutationObserver((records) => {
      if ((this.enabled || this.entries.length) && records.some((r) => !this.contains(r.target)))
        this.refresh();
    });
    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        'data-correction-anchor',
        'placeholder',
        'aria-label',
        'alt',
        'title',
        'hidden',
        'open',
      ],
    });
    if (this.entries.length) this.refresh();
    if (storage.get(MODE_KEY)) this.mode(true);
    this.renderQueue();
    this.scheduleCheck(20_000);
  }

  disconnectedCallback() {
    this.life.abort();
    this.observer.disconnect();
    for (const t of [this.hideTimer, this.checkTimer, this.toastTimer, this.press?.timer])
      clearTimeout(t);
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.moveFrame);
    CSS.highlights?.delete('cor-hover');
    CSS.highlights?.delete('cor-local');
    document.documentElement.classList.remove('cor-on');
  }

  // ---------- Modo ----------
  mode(enabled) {
    this.enabled = enabled;
    storage.set(MODE_KEY, enabled ? '1' : null);
    document.documentElement.classList.toggle('cor-on', enabled);
    this.ui.toggle.setAttribute('aria-pressed', String(enabled));
    this.ui.toggle.title = enabled ? 'Salir del modo de corrección' : 'Modo de corrección';
    if (!enabled) {
      this.close(false);
      this.panel(false);
      this.hide();
    }
    if (enabled) {
      this.loadRefs();
      this.sync().catch(() => {});
    }
    this.renderQueue();
    this.refresh();
  }

  // Recalcula fragmentos y vuelve a aplicar correcciones cuando la lección
  // re-renderiza (nueva tarjeta, opción, explicación…).
  refresh() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      this.items = this.enabled || this.entries.length ? fragments(document) : [];
      this.byEl = new Map();
      const marks = [];
      for (const f of this.items) {
        if (!this.byEl.has(f.el)) this.byEl.set(f.el, []);
        this.byEl.get(f.el).push(f);
        const row = this.entries.find(
          (e) =>
            e.target === f.target &&
            (e.source === f.value || e.proposal === f.value || (e.local && e.original === f.value)),
        );
        f.source = row?.source ?? f.value;
        if (!row) continue;
        if (f.value !== row.proposal) {
          applyFragment(f, row.proposal);
          f.value = row.proposal;
        }
        if (row.local) marks.push(f);
      }
      this.markLocal(marks);
      if (this.enabled) this.loadUnits().then((loaded) => loaded.length && this.refresh());
      if (this.hovered && !this.hovered.el.isConnected) {
        const same = this.items.find((f) => f.target === this.hovered.target);
        if (same && !this.ui.pop.hidden) this.hovered = same;
        else if (this.ui.pop.hidden) this.hide();
      }
    });
  }

  markLocal(list) {
    if (!globalThis.Highlight || !CSS.highlights) return;
    const ranges = list.map(rangeOf).filter(Boolean);
    if (ranges.length) CSS.highlights.set('cor-local', new Highlight(...ranges));
    else CSS.highlights.delete('cor-local');
  }

  // ---------- Señalar un texto ----------
  // Sólo fragmentos visibles bajo el puntero: un único botón, nunca lápices fijos.
  pick(target, x, y) {
    if (!(target instanceof Element) || target.closest(SKIP)) return null;
    let nearest = null;
    for (let el = target; el && el !== document.body; el = el.parentElement) {
      const list = this.byEl.get(el);
      if (!list) continue;
      const shown = list.filter((f) => visible(f) && !this.untranslated(f));
      const hit = shown.find((f) => !f.attr && rectsOf(f).some((r) => inside(r, x, y)));
      if (hit) return this.inlineBasque(hit, target) ? null : hit;
      if (!nearest && shown.length) nearest = { el, shown };
    }
    // Enlace, botón u opción con un único texto traducido y nada en euskera: vale
    // todo el control (relleno, icono, círculo de progreso…).
    const control = target.closest(INTERACTIVE);
    if (control && !control.closest(SKIP) && !control.querySelector('[data-euskera],[lang]:not([lang="is"])')) {
      const inner = [];
      for (const el of [control, ...control.querySelectorAll('*')])
        for (const f of this.byEl.get(el) ?? [])
          if (!f.attr && visible(f) && !this.untranslated(f)) inner.push(f);
      if (inner.length === 1) return inner[0];
    }
    // Campo o icono sin texto: su marcador o etiqueta.
    if (nearest?.el === target && !nearest.shown.some((f) => !f.attr)) return nearest.shown[0];
    return null;
  }

  pointerMove(e) {
    if (this.press && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > 10)
      this.pointerEnd(true);
    if (!this.enabled || e.pointerType === 'touch' || !this.ui.pop.hidden) return;
    if (this.contains(e.target)) return clearTimeout(this.hideTimer);
    cancelAnimationFrame(this.moveFrame);
    const { target, clientX: x, clientY: y } = e;
    this.moveFrame = requestAnimationFrame(() => {
      const f = this.pick(target, x, y);
      if (f) this.show(f);
      else if (this.hovered) this.hideSoon();
    });
  }

  pointerDown(e) {
    const ours = this.contains(e.target);
    // Pulsar fuera del editor o de la cola sólo los cierra: no responde al ejercicio.
    if (!this.ui.pop.hidden && !this.ui.pop.contains(e.target)) {
      this.close();
      if (!ours) {
        this.swallowUntil = Date.now() + 700;
        e.preventDefault();
      }
      return;
    }
    if (!this.ui.panel.hidden && !ours) {
      this.panel(false);
      this.swallowUntil = Date.now() + 700;
      e.preventDefault();
      return;
    }
    if (!this.enabled || this.contains(e.target)) return;
    if (this.hovered && e.pointerType === 'touch') this.hide();
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    const { target, clientX: x, clientY: y } = e;
    this.longPressed = false;
    this.press = {
      x,
      y,
      timer: setTimeout(() => {
        const f = this.pick(target, x, y);
        if (!f) return;
        this.longPressed = true;
        getSelection()?.removeAllRanges();
        navigator.vibrate?.(8);
        this.show(f, { x, y });
      }, LONG_PRESS),
    };
  }

  pointerEnd(cancel = false) {
    if (!this.press) return;
    clearTimeout(this.press.timer);
    this.press = null;
    // Al soltar una pulsación larga no se envía el toque a la tarjeta u opción.
    if (this.longPressed && !cancel) this.swallowUntil = Date.now() + 600;
    setTimeout(() => (this.longPressed = false), 650);
  }

  swallow(e) {
    if (Date.now() < (this.swallowUntil ?? 0) && !this.contains(e.target)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    this.swallowUntil = 0;
  }

  show(f, touch = null) {
    clearTimeout(this.hideTimer);
    this.hovered = f;
    this.touch = touch;
    this.highlight(f);
    const edit = this.ui.edit;
    edit.hidden = false;
    edit.toggleAttribute('data-touch', !!touch);
    edit.setAttribute('aria-label', 'Editar traducción: ' + short(f.value, 60));
    edit.title = 'Editar traducción';
    this.placeEdit();
  }

  placeEdit() {
    const f = this.hovered;
    const rects = f ? rectsOf(f) : [];
    if (!f || !rects.length || !visible(f)) return this.hide();
    const edit = this.ui.edit;
    const size = this.touch ? 44 : 28;
    let x, y;
    if (this.touch) {
      // Por encima del dedo, para que no lo tape.
      const top = union(rects).top;
      x = this.touch.x - size / 2;
      y = top - size - 10 > 8 ? top - size - 10 : union(rects).bottom + 10;
    } else {
      const last = rects[rects.length - 1];
      x = last.right + 3;
      if (x + size > innerWidth - 4) x = last.right - size;
      y = last.top + last.height / 2 - size / 2;
    }
    edit.style.left = clamp(x, 4, innerWidth - size - 4) + 'px';
    edit.style.top = clamp(y, 4, innerHeight - size - 4) + 'px';
  }

  highlight(f) {
    const range = rangeOf(f);
    const box = this.ui.box;
    if (range && globalThis.Highlight && CSS.highlights) {
      CSS.highlights.set('cor-hover', new Highlight(range));
      box.hidden = true;
      return;
    }
    CSS.highlights?.delete('cor-hover');
    const r = union(rectsOf(f));
    Object.assign(box.style, {
      left: r.left - 2 + 'px',
      top: r.top - 2 + 'px',
      width: r.right - r.left + 4 + 'px',
      height: r.bottom - r.top + 4 + 'px',
    });
    box.hidden = false;
  }

  hideSoon() {
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.ui.pop.hidden && this.hide(), 350);
  }

  hide() {
    clearTimeout(this.hideTimer);
    this.hovered = null;
    this.ui.edit.hidden = true;
    this.ui.box.hidden = true;
    CSS.highlights?.delete('cor-hover');
  }

  reposition() {
    cancelAnimationFrame(this.posFrame);
    this.posFrame = requestAnimationFrame(() => {
      if (!this.hovered) return;
      if (!this.ui.pop.hidden) {
        if (!this.ui.box.hidden) this.highlight(this.hovered);
        this.placePop();
      } else {
        this.highlight(this.hovered);
        this.placeEdit();
      }
    });
  }

  // ---------- Editor en el sitio ----------
  open(f) {
    this.panel(false);
    if (this.ui.pop.hidden)
      this.saved = { x: scrollX, y: scrollY, focus: document.activeElement };
    this.hovered = f;
    this.highlight(f);
    this.ui.edit.hidden = true;
    const current = {
      id: crypto.randomUUID(),
      route: this.route,
      target: f.target,
      source: f.source ?? f.value,
      original: f.value,
      spanish: '',
      fragment: f,
    };
    this.current = current;
    const form = this.ui.pop;
    form.reset();
    form.elements.proposal.value = f.value;
    this.status('');
    this.busy(false);
    const anchor = f.el.closest('[data-correction-anchor]')?.dataset.correctionAnchor ?? '';
    this.q('[data-kind]').textContent = f.attr
      ? ATTRS[f.attr]
      : (KINDS[anchor.split(':')[0]] ?? 'Texto');
    // Otros textos del mismo elemento (p. ej. un título emergente).
    const chips = this.q('[data-chips]');
    chips.replaceChildren();
    const siblings = (this.byEl.get(f.el) ?? []).filter((x) => visible(x) && !this.untranslated(x));
    if (siblings.length > 1)
      for (const other of siblings) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.textContent = other.attr ? ATTRS[other.attr] : 'Texto';
        chip.setAttribute('aria-pressed', String(other === f));
        chip.onclick = () => this.open(other);
        chips.append(chip);
      }
    const ref = this.q('[data-spanish]');
    ref.textContent = '…';
    this.q('[data-reference]').hidden = false;
    form.hidden = false;
    this.grow();
    this.placePop();
    const input = form.elements.proposal;
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    this.spanishPending = this.spanish(f)
      .catch(() => '')
      .then((value) => {
        if (this.current !== current) return;
        current.spanish = value;
        ref.textContent = value;
        this.q('[data-reference]').hidden = !value;
        this.placePop();
      });
  }

  grow() {
    const input = this.ui.pop.elements.proposal;
    input.style.height = 'auto';
    input.style.height = input.scrollHeight + 2 + 'px';
  }

  placePop() {
    const pop = this.ui.pop;
    if (pop.hidden || !this.hovered) return;
    const rects = rectsOf(this.hovered);
    const vv = window.visualViewport;
    const top0 = vv ? vv.offsetTop : 0;
    const height = vv ? vv.height : innerHeight;
    const width = vv ? vv.width : innerWidth;
    const left0 = vv ? vv.offsetLeft : 0;
    const a = rects.length ? union(rects) : { left: 8, right: 8, top: top0 + 8, bottom: top0 + 8 };
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    let top = a.bottom + 8;
    if (top + h > top0 + height - 8) top = a.top - h - 8;
    top = clamp(top, top0 + 8, Math.max(top0 + 8, top0 + height - h - 8));
    pop.style.top = top + 'px';
    pop.style.left = clamp(a.left - 8, left0 + 8, Math.max(left0 + 8, left0 + width - w - 8)) + 'px';
  }

  popKey(e) {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
    } else if (e.key === 'Enter' && !e.shiftKey && e.target.matches('textarea, input')) {
      e.preventDefault();
      this.save('apply');
    }
  }

  close(restore = true) {
    const form = this.ui.pop;
    if (form.hidden) return;
    form.hidden = true;
    this.current = null;
    this.hide();
    const saved = this.saved;
    this.saved = null;
    if (restore && saved) {
      if (saved.focus instanceof HTMLElement && saved.focus.isConnected && saved.focus !== document.body)
        saved.focus.focus({ preventScroll: true });
      else document.activeElement?.blur?.();
      scrollTo(saved.x, saved.y);
    }
  }

  status(text) {
    this.q('[data-status]').textContent = text;
  }

  busy(on) {
    for (const b of this.ui.pop.querySelectorAll('button[type=submit]')) b.disabled = on;
  }

  async save(kind) {
    const current = this.current;
    if (!current || this.saving) return;
    const form = this.ui.pop;
    const text = form.elements.proposal.value.trim();
    const changed = !!text && text !== current.original;
    if (kind === 'apply' && !changed)
      return this.status(
        text ? 'El texto no ha cambiado. Corrígelo o usa «Marcar para revisar».' : 'Escribe la corrección.',
      );
    this.saving = true;
    this.busy(true);
    this.status('');
    try {
      await Promise.race([this.spanishPending, new Promise((r) => setTimeout(r, 1200))]);
      const { fragment, ...row } = current;
      const comment = form.elements.comment.value.trim();
      // Una duda no entra en la publicación: la sugerencia va en el comentario.
      row.proposal = kind === 'apply' ? text : '';
      row.comment =
        kind === 'apply' ? comment : [changed && 'Sugerencia: ' + text, comment].filter(Boolean).join('\n');
      await api('save', row);
      if (this.current !== current) return;
      if (kind === 'apply') {
        this.applyLocal(fragment, row);
        this.queue = cola.enqueue(this.queue, row);
        this.saveQueue();
        this.close();
        const n = cola.counts(this.queue).pending;
        this.toast('Guardado. Sin publicar: ' + n + '.');
      } else {
        this.close();
        this.toast('Marcado para revisar.');
      }
    } catch (err) {
      if (this.current === current) this.status(err.message);
    } finally {
      this.saving = false;
      this.busy(false);
    }
  }

  // El texto corregido se ve ya; refresh() lo mantiene si la lección re-renderiza.
  applyLocal(f, row) {
    const entry = { ...row, local: true };
    this.local = [...this.local.filter((e) => e.id !== row.id), entry];
    this.entries = effective([...this.built, ...this.local]);
    if (f.el.isConnected) {
      applyFragment(f, row.proposal);
      f.value = row.proposal;
    }
    this.refresh();
  }

  revertLocal(item) {
    this.local = this.local.filter((e) => e.id !== item.id);
    this.entries = effective([...this.built, ...this.local]);
    if (item.route !== this.route) return;
    for (const f of this.items)
      if (f.target === item.target && f.value === item.proposal && f.el.isConnected) {
        applyFragment(f, item.original);
        f.value = item.original;
      }
    this.refresh();
  }

  // ---------- Cola y publicación ----------
  saveQueue() {
    storage.set(QUEUE_KEY, this.queue.length ? JSON.stringify(this.queue) : null);
    this.renderQueue?.();
  }

  // D1 es la memoria: trae lo guardado desde otros dispositivos o URLs y retira
  // lo que ya no está pendiente.
  async sync() {
    const { rows } = await api('list');
    this.rows = rows;
    const before = this.queue;
    this.queue = cola.merge(before, rows);
    for (const item of before)
      if (item.state === 'pending' && !this.queue.some((i) => i.id === item.id)) this.revertLocal(item);
    for (const entry of cola.overlay(this.queue, this.route))
      if (!this.local.some((e) => e.id === entry.id)) this.local.push(entry);
    this.entries = effective([...this.built, ...this.local]);
    this.saveQueue();
    this.refresh();
    return rows;
  }

  // Sólo al pulsar «Publicar»: todo lo guardado, en un commit por tanda de 50.
  async publish() {
    if (this.publishing) return;
    this.publishing = true;
    this.lastError = '';
    this.renderQueue();
    let published = 0;
    const tried = new Set();
    try {
      for (;;) {
        const rows = await this.sync();
        const ids = cola.batch(this.queue, rows.map((r) => r.id)).filter((id) => !tried.has(id));
        if (!ids.length) break;
        ids.forEach((id) => tried.add(id));
        this.queue = cola.mark(this.queue, ids, 'publishing');
        this.saveQueue();
        let result;
        try {
          result = await api('apply', { ids });
        } catch (err) {
          this.queue = cola.mark(this.queue, ids, 'pending', Date.now(), err.message);
          throw err;
        }
        const before = this.queue;
        this.queue = cola.settle(this.queue, result);
        for (const item of this.queue)
          if (item.state === 'conflict' && before.find((i) => i.id === item.id)?.state !== 'conflict')
            this.revertLocal(item);
        published += (result.applied ?? []).length;
        this.saveQueue();
      }
      const c = cola.counts(this.queue);
      this.toast(
        c.conflict
          ? (published ? 'Publicados ' + published + '; ' : '') + 'hay conflictos. Revisa la lista.'
          : published
            ? 'Publicado. El despliegue tarda unos 3 minutos.'
            : 'No hay cambios guardados para publicar.',
      );
    } catch (err) {
      this.lastError = err.message;
      this.toast('No se pudo publicar. Los cambios siguen guardados.');
    } finally {
      this.publishing = false;
      this.saveQueue();
    }
    this.scheduleCheck(60_000);
  }

  scheduleCheck(delay = 30_000) {
    clearTimeout(this.checkTimer);
    if (!cola.counts(this.queue).published) return;
    this.checkTimer = setTimeout(() => this.checkDeploy(), delay);
  }

  // El despliegue ha terminado cuando el HTML servido ya trae el id en su catálogo.
  async checkDeploy() {
    const routes = [...new Set(this.queue.filter((i) => i.state === 'published').map((i) => i.route))];
    let ids = [];
    for (const route of routes.slice(0, 10)) {
      try {
        const response = await fetch(route + '?correcciones=' + Date.now(), {
          cache: 'no-store',
          signal: this.life.signal,
        });
        if (!response.ok) continue;
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        const data = doc.querySelector('translation-editor')?.getAttribute('data-entries');
        ids = ids.concat(JSON.parse(data || '[]').map((e) => e.id));
      } catch {
        /* Sin red: se reintenta más tarde. */
      }
    }
    const before = cola.counts(this.queue).published;
    this.queue = cola.parse(JSON.stringify(cola.deployed(this.queue, ids)));
    const live = before - cola.counts(this.queue).published;
    if (live) this.toast(live === 1 ? 'Corrección desplegada.' : live + ' correcciones desplegadas.');
    this.saveQueue();
    this.scheduleCheck();
  }

  async undo(item) {
    try {
      if (item.state !== 'conflict') {
        const { count } = await api('discard', { ids: [item.id] });
        if (!count) throw Error('Ya se está publicando; corrígelo de nuevo si hace falta.');
        this.revertLocal(item);
      }
      this.queue = cola.remove(this.queue, [item.id]);
      if (item.state === 'conflict') await api('discard', { ids: [item.id] }).catch(() => {});
      this.saveQueue();
    } catch (err) {
      this.q('[data-queue-status]').textContent = err.message;
    }
  }

  panel(open, focusToggle = false) {
    const panel = this.ui.panel;
    if (open === !panel.hidden) return;
    panel.hidden = !open;
    this.ui.count.setAttribute('aria-expanded', String(open));
    if (open) {
      this.close();
      this.hide();
      this.ui.toast.textContent = '';
      this.renderQueue();
      this.loadReview();
      panel.querySelector('[data-action=publish]').focus({ preventScroll: true });
    } else if (focusToggle) this.ui.count.focus({ preventScroll: true });
  }

  renderQueue() {
    if (!this.ui) return;
    const c = cola.counts(this.queue);
    const count = this.ui.count;
    const publish = this.ui.publish;
    // Junto al botón del modo: «Publicar N» (lo guardado sin publicar) y la lista.
    publish.hidden = !(this.enabled || c.pending || this.publishing);
    publish.disabled = !c.pending || this.publishing;
    publish.toggleAttribute('data-busy', !!this.publishing);
    publish.firstChild.textContent = this.publishing ? 'Publicando… ' : 'Publicar ';
    this.q('[data-count]').textContent = String(c.pending);
    publish.title = c.pending
      ? 'Publicar ' + c.pending + ' cambios guardados en un solo commit'
      : 'No hay cambios guardados sin publicar';
    count.hidden = !(this.enabled || c.conflict);
    count.dataset.tone = c.conflict ? 'conflict' : c.publishing ? 'busy' : c.pending ? 'pending' : 'done';
    count.title =
      [
        c.pending && c.pending + ' sin publicar',
        c.publishing && c.publishing + ' publicando',
        c.published && c.published + ' publicados (desplegando)',
        c.conflict && c.conflict + ' en conflicto',
      ]
        .filter(Boolean)
        .join(' · ') || 'Cambios guardados';
    if (this.ui.panel.hidden) return;
    this.q('[data-pending]').textContent = String(c.pending);
    this.ui.panel.querySelector('[data-action=publish]').disabled = !c.pending || this.publishing;
    const status = this.q('[data-queue-status]');
    status.textContent = this.lastError
      ? this.lastError
      : this.publishing
        ? 'Publicando en un solo commit…'
        : c.pending
          ? 'Guardados en la base de datos. No se publica nada hasta que pulses «Publicar».'
          : c.published
            ? 'Publicado. El despliegue tarda unos 3 minutos; hasta entonces ves el texto corregido en local.'
            : c.total
              ? ''
              : 'No hay cambios en la cola.';
    const list = this.q('[data-items]');
    list.replaceChildren(
      ...[...this.queue].reverse().map((item) => {
        const li = document.createElement('li');
        const row = document.createElement('div');
        row.className = 'cor-row';
        const state = document.createElement('span');
        state.className = 'cor-state';
        state.dataset.state = item.state;
        state.textContent = {
          pending: 'Guardado',
          publishing: 'Publicando',
          published: 'Publicado',
          conflict: 'Conflicto',
        }[item.state];
        const where = document.createElement('small');
        where.textContent = item.route.replace(/^\/is\//, '').replace(/\/$/, '') || 'portada';
        row.append(state, where);
        if (item.state === 'pending' || item.state === 'conflict') {
          const undo = document.createElement('button');
          undo.type = 'button';
          undo.textContent = item.state === 'conflict' ? 'Descartar' : 'Deshacer';
          undo.onclick = () => this.undo(item);
          row.append(undo);
        }
        const change = document.createElement('div');
        const del = document.createElement('del');
        del.textContent = short(item.original, 140);
        const ins = document.createElement('ins');
        ins.textContent = short(item.proposal, 140);
        change.append(del, ' → ', ins);
        li.append(row, change);
        if (item.error) {
          const err = document.createElement('span');
          err.className = 'cor-err';
          err.textContent = item.error;
          li.append(err);
        }
        return li;
      }),
    );
  }

  // Marcas para revisar (sin texto propuesto), también de otros dispositivos.
  async loadReview() {
    const box = this.q('[data-review-rows]');
    const counter = this.q('[data-review-count]');
    try {
      const rows = (await this.sync()).filter((r) => !r.proposal);
      counter.textContent = '(' + rows.length + ')';
      box.replaceChildren(...rows.map((row) => this.reviewRow(row)));
      if (!rows.length) {
        const p = document.createElement('p');
        p.className = 'cor-empty';
        p.textContent = 'Nada marcado para revisar.';
        box.append(p);
      }
    } catch (err) {
      counter.textContent = '';
      const p = document.createElement('p');
      p.className = 'cor-err';
      p.textContent = err.message;
      box.replaceChildren(p);
    }
  }

  reviewRow(row) {
    const article = document.createElement('article');
    const where = document.createElement('small');
    where.textContent = row.route.replace(/^\/is\//, '').replace(/\/$/, '') || 'portada';
    article.append(where);
    for (const [label, value] of [
      ['IS', row.original],
      ['ES', row.spanish],
      ['Comentario', row.comment],
    ]) {
      if (!value) continue;
      const p = document.createElement('p');
      p.textContent = label + ' · ' + value;
      article.append(p);
    }
    const input = document.createElement('textarea');
    input.rows = 2;
    input.lang = 'is';
    input.maxLength = 12000;
    input.value = /^Sugerencia: (.*)$/m.exec(row.comment || '')?.[1] || row.original;
    input.setAttribute('aria-label', 'Corrección');
    const actions = document.createElement('div');
    actions.className = 'cor-row';
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = 'cor-primary';
    apply.textContent = 'Guardar';
    const discard = document.createElement('button');
    discard.type = 'button';
    discard.textContent = 'Descartar';
    const msg = document.createElement('span');
    msg.className = 'cor-err';
    actions.append(apply, discard, msg);
    article.append(input, actions);
    apply.onclick = async () => {
      const proposal = input.value.trim();
      if (!proposal || proposal === row.original) return (msg.textContent = 'Escribe una corrección distinta.');
      try {
        // Pasa a ser un cambio guardado: se publica con los demás.
        await api('resolve', { id: row.id, proposal });
        article.remove();
        await this.sync();
      } catch (err) {
        msg.textContent = err.message;
      }
    };
    discard.onclick = async () => {
      try {
        await api('discard', { ids: [row.id] });
        article.remove();
      } catch (err) {
        msg.textContent = err.message;
      }
    };
    return article;
  }

  toast(text) {
    if (!this.ui.panel.hidden) {
      this.q('[data-queue-status]').textContent = text;
      return;
    }
    const el = this.ui.toast;
    el.textContent = text;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => (el.textContent = ''), 3200);
  }

  // ---------- Referencia española ----------
  // Se precarga al activar el modo: sirve para mostrarla y para saber qué no es
  // traducción (un texto idéntico en la versión española es euskera o un nombre).
  loadRefs() {
    this.refs ??= (async () => {
      const page = new Map();
      try {
        const r = await fetch(this.route.replace(/^\/is\//, '/es/'), { signal: this.life.signal });
        if (r.ok)
          for (const x of fragments(new DOMParser().parseFromString(await r.text(), 'text/html')))
            if (!page.has(x.target)) page.set(x.target, x.value);
      } catch {
        /* Sin referencia: se permite editar y no se muestra el español. */
      }
      let bank = null;
      if (this.route.endsWith('/simulakroa/'))
        bank = (await import('../../data/bank/a1.es.json').catch(() => ({ default: null }))).default;
      this.refData = { page, bank };
      this.refresh();
      return this.refData;
    })();
    return this.refs;
  }

  // Repasos: cada ejercicio viene de una unidad distinta.
  loadUnits() {
    this.units ??= new Map();
    const pending = [];
    for (const el of document.querySelectorAll('[data-correction-unit]')) {
      const unit = el.dataset.correctionUnit;
      if (!unit || this.units.has(unit)) continue;
      const load = fetch('/es/repaso/' + encodeURIComponent(unit) + '.json', { signal: this.life.signal })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
        .then((data) => {
          this.units.set(unit, data);
          return data;
        });
      this.units.set(unit, load);
      pending.push(load);
    }
    return Promise.all(pending);
  }

  // Valor español del fragmento con lo ya cargado; undefined si no se conoce.
  refValue(f) {
    const root = f.el.closest('[data-correction-root]');
    const field = f.el.closest('[data-correction-anchor]')?.dataset.correctionAnchor ?? '';
    const bank = this.refData?.bank;
    if (root?.dataset.correctionAnchor.startsWith('exercise:')) {
      const id = root.dataset.correctionAnchor.slice(9);
      this.pageExercises ??= JSON.parse(document.getElementById('correction-exercises')?.textContent || '[]');
      let list = this.pageExercises;
      const unit = root.closest('[data-correction-unit]')?.dataset.correctionUnit;
      if (unit) {
        const data = this.units?.get(unit);
        if (!data || data instanceof Promise) return undefined;
        const owner = root.closest('[data-correction-owner]')?.dataset.correctionOwner;
        list = data.lessons?.find((l) => l.id === owner)?.exercises ?? [];
      }
      if (bank)
        list = [
          ...bank.items,
          ...bank.pairSets,
          ...bank.readings.flatMap((r) => r.questions),
          ...bank.listenings.flatMap((r) => r.questions),
          { id: 'sim-fc', cards: bank.cards },
        ];
      const ex = list.find((item) => item.id === id);
      if (ex) {
        if (field === 'prompt' || field === 'explanation') return ex[field] || undefined;
        if (field.startsWith('option:'))
          return ex.options?.[Number(f.el.closest('[data-option-index]')?.dataset.optionIndex)];
        if (field.startsWith('card:') || field.startsWith('pair:'))
          return (ex.cards ?? ex.pairs)?.find((i) => i.eu === field.slice(5))?.es;
      }
    }
    if (root && bank) {
      const entry = [...bank.readings, ...bank.listenings, ...bank.writings].find((item) =>
        root.dataset.correctionAnchor.endsWith(':' + item.id),
      );
      if (entry && ['title', 'task', 'model'].includes(field) && entry[field])
        return new DOMParser().parseFromString(entry[field], 'text/html').body.textContent.trim();
    }
    return this.refData?.page.get(f.target);
  }

  // Euskera sin marcar (opciones, cursivas de las tablas…): igual en la versión
  // española, o igual a la palabra vasca de su tarjeta o pareja.
  untranslated(f) {
    const norm = (v) => String(v).replace(/\s+/g, ' ').trim();
    const text = norm(f.source ?? f.value);
    const ref = this.refValue(f);
    if (ref !== undefined && norm(ref) === text) return true;
    const anchor = f.el.closest('[data-correction-anchor]')?.dataset.correctionAnchor ?? '';
    return /^(card|pair):/.test(anchor) && norm(anchor.slice(5)) === text;
  }

  // Una cursiva o negrita dentro de una frase islandesa que aparece tal cual en
  // la frase española es euskera: sobre ella no se ofrece editar la frase.
  inlineBasque(f, target) {
    if (!f.nodes || target === f.el) return false;
    const inline = target.closest('em, strong, i, b, code, mark');
    if (!inline || !f.el.contains(inline)) return false;
    const norm = (v) => v.replace(/\s+/g, ' ').trim().toLocaleLowerCase('is');
    const word = norm(inline.textContent);
    const ref = this.refValue(f);
    return /\p{L}/u.test(word) && typeof ref === 'string' && norm(ref).includes(word);
  }

  async spanish(f) {
    await Promise.all([this.loadRefs(), this.loadUnits()]);
    const value = this.refValue(f);
    if (value) return value;
    const { spanishForIcelandic } = await import('../../i18n/ui');
    return spanishForIcelandic(f.source) ?? '';
  }
}
if (!customElements.get('translation-editor'))
  customElements.define('translation-editor', TranslationEditor);
