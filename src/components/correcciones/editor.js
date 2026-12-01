import { fragments, effective, applyFragment } from '../../lib/correcciones/fragmentos.mjs';

const preference = 'correcciones-is-activas';
async function api(action, fields = {}) {
  const response = await fetch('/api/correcciones', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...fields }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error(data.error || 'El servicio de correcciones no está disponible.'), {
      status: response.status,
    });
  return data;
}

class TranslationEditor extends HTMLElement {
  q(selector) {
    return this.querySelector(selector);
  }
  connectedCallback() {
    this.life = new AbortController();
    this.entries = effective(JSON.parse(this.dataset.entries));
    this.dialog = this.q('dialog');
    this.enabled = false;
    this.reference = null;
    const listen = (el, name, fn) => el.addEventListener(name, fn, { signal: this.life.signal });
    listen(this, 'click', (e) => {
      const button = e.target.closest('[data-action]');
      if (button) this.run(() => this.action(button.dataset.action));
    });
    listen(this, 'submit', (e) => {
      e.preventDefault();
      this.run(() => this.submit(e.target, e.submitter?.value));
    });
    listen(this.q('[data-all]'), 'change', (e) => {
      this.querySelectorAll('[data-select]').forEach((el, i) => {
        el.checked = e.target.checked && i < 50;
      });
    });
    listen(window, 'scroll', () => this.layout(), { passive: true });
    listen(window, 'resize', () => this.layout());
    listen(this.dialog, 'close', () => this.layout());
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
    if (sessionStorage.getItem(preference))
      this.run(async () => {
        try {
          await api('session');
          if (this.isConnected) this.mode(true);
        } catch {
          sessionStorage.removeItem(preference);
        }
      });
  }
  disconnectedCallback() {
    this.life.abort();
    this.observer.disconnect();
    clearTimeout(this.noticeTimer);
    cancelAnimationFrame(this.frame);
    cancelAnimationFrame(this.layoutFrame);
  }
  async run(fn) {
    if (this.busy) return;
    this.busy = true;
    try {
      await fn();
    } catch (err) {
      if (!this.isConnected) return;
      if (err.status === 401 && this.view !== 'login') {
        this.resume = this.dialog.open ? this.view : null;
        this.open('login', 'Acceso de edición');
      } else if (!this.dialog.open) this.open('login', 'Acceso de edición');
      this.q('[data-status]').textContent = err.message;
    } finally {
      this.busy = false;
    }
  }
  mode(enabled) {
    cancelAnimationFrame(this.layoutFrame);
    this.enabled = enabled;
    if (enabled) sessionStorage.setItem(preference, '1');
    else sessionStorage.removeItem(preference);
    this.q('[data-action=toggle]').setAttribute('aria-pressed', String(enabled));
    this.q('[data-action=review]').hidden = !enabled;
    this.q('.cor-pens').replaceChildren();
    this.refresh();
  }
  refresh() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => {
      this.items = this.enabled || this.entries.length ? fragments(document) : [];
      for (const f of this.items) {
        const row = this.entries.find(
          (e) => e.target === f.target && (e.source === f.value || e.proposal === f.value),
        );
        f.source = row?.source ?? f.value;
        if (row && f.value !== row.proposal) {
          applyFragment(f, row.proposal);
          f.value = row.proposal;
        }
      }
      this.layout();
    });
  }
  layout() {
    if (!this.enabled || this.dialog.open) return;
    cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = requestAnimationFrame(() => {
      if (!this.enabled || this.dialog.open) return;
      const layer = this.q('.cor-pens');
      const icons = document.createDocumentFragment();
      const positions = new Set();
      for (const f of this.items ?? []) {
        if (!f.el.isConnected || !f.el.getClientRects().length || f.el.closest('[inert],[hidden]'))
          continue;
        let bounds = f.el;
        if (f.node) {
          bounds = document.createRange();
          bounds.selectNodeContents(f.node);
        }
        const rect = bounds.getBoundingClientRect();
        if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight) continue;
        let x = Math.max(0, Math.min(innerWidth - 22, rect.right - 4));
        let y = Math.max(0, Math.min(innerHeight - 22, rect.top - 10));
        while (positions.has(Math.round(x / 20) + ',' + Math.round(y / 20)) && x >= 22) x -= 22;
        positions.add(Math.round(x / 20) + ',' + Math.round(y / 20));
        const pen = document.createElement('button');
        pen.className = 'cor-pen';
        pen.type = 'button';
        pen.textContent = '✎';
        pen.title = 'Editar ' + f.value.slice(0, 100);
        pen.setAttribute('aria-label', pen.title);
        pen.style.left = x + 'px';
        pen.style.top = y + 'px';
        pen.onclick = () => this.edit(f);
        icons.append(pen);
      }
      layer.replaceChildren(icons);
    });
  }
  open(view, title) {
    this.view = view;
    for (const pane of this.querySelectorAll('[data-view]')) pane.hidden = pane.dataset.view !== view;
    this.q('#cor-title').textContent = title;
    this.q('[data-status]').textContent = '';
    if (!this.dialog.open) this.dialog.showModal();
  }
  async action(action) {
    if (action === 'close') {
      this.resume = null;
      this.dialog.close();
      this.layout();
      return;
    }
    if (action === 'toggle') {
      if (this.enabled) {
        await api('logout');
        this.mode(false);
        return;
      }
      try {
        await api('session');
        this.mode(true);
      } catch (err) {
        if (err.status !== 401) throw err;
        this.open('login', 'Acceso de edición');
      }
    }
    if (action === 'review') {
      this.open('review', 'Propuestas pendientes');
      await this.review();
    }
    if (action === 'apply' || action === 'discard') {
      const ids = [...this.querySelectorAll('[data-select]:checked')].map((el) => el.value);
      if (!ids.length || ids.length > 50) throw Error('Selecciona entre 1 y 50 propuestas.');
      if (action === 'apply' && ids.some((id) => !this.rows.find((r) => r.id === id)?.proposal))
        throw Error('Añade primero una corrección a cada marca seleccionada.');
      const data = await api(action, { ids });
      await this.review();
      this.q('[data-status]').textContent =
        (action === 'apply' ? 'Aplicadas en Git: ' : 'Descartadas: ') +
        data.count +
        (data.conflicts ? '. Conflictos pendientes: ' + data.conflicts : '');
    }
  }
  async spanish(f) {
    const root = f.el.closest('[data-correction-root]');
    const field = f.el.closest('[data-correction-anchor]')?.dataset.correctionAnchor ?? '';
    if (root?.dataset.correctionAnchor.startsWith('exercise:')) {
      const id = root.dataset.correctionAnchor.slice(9);
      let list = JSON.parse(document.getElementById('correction-exercises')?.textContent || '[]');
      const unit = root.closest('[data-correction-unit]')?.dataset.correctionUnit;
      if (unit) {
        const response = await fetch('/es/repaso/' + encodeURIComponent(unit) + '.json', {
          signal: this.life.signal,
        });
        if (response.ok)
          list =
            (await response.json()).lessons.find(
              (l) => l.id === root.closest('[data-correction-owner]').dataset.correctionOwner,
            )?.exercises ?? [];
      }
      if (location.pathname.endsWith('/simulakroa/')) {
        const { default: bank } = await import('../../data/bank/a1.es.json');
        list = [
          ...bank.items,
          ...bank.pairSets,
          ...bank.readings.flatMap((r) => r.questions),
          ...bank.listenings.flatMap((r) => r.questions),
          { id: 'sim-fc', cards: bank.cards },
        ];
      }
      const ex = list.find((item) => item.id === id);
      if (ex) {
        if (field === 'prompt' || field === 'explanation') return ex[field] || '';
        if (field.startsWith('option:'))
          return ex.options?.[Number(f.el.closest('[data-option-index]')?.dataset.optionIndex)] || '';
        if (field.startsWith('card:') || field.startsWith('pair:'))
          return (ex.cards ?? ex.pairs)?.find((i) => i.eu === field.slice(5))?.es || '';
      }
    }
    if (root && location.pathname.endsWith('/simulakroa/')) {
      const { default: bank } = await import('../../data/bank/a1.es.json');
      const entry = [...bank.readings, ...bank.listenings, ...bank.writings].find((item) =>
        root.dataset.correctionAnchor.endsWith(':' + item.id),
      );
      if (entry && ['title', 'task', 'model'].includes(field) && entry[field]) {
        return new DOMParser().parseFromString(entry[field], 'text/html').body.textContent.trim();
      }
    }
    this.reference ??= fetch(location.pathname.replace(/^\/is\//, '/es/'), { signal: this.life.signal })
      .then(async (r) =>
        r.ok ? fragments(new DOMParser().parseFromString(await r.text(), 'text/html')) : [],
      )
      .catch(() => []);
    const paired = (await this.reference).find((item) => item.target === f.target)?.value;
    if (paired) return paired;
    const { spanishForIcelandic } = await import('../../i18n/ui');
    return spanishForIcelandic(f.source) ?? '';
  }
  edit(f) {
    this.current = {
      id: crypto.randomUUID(),
      route: location.pathname.replace(/\/?$/, '/'),
      target: f.target,
      source: f.source,
      original: f.value,
      spanish: '',
    };
    const current = this.current;
    const form = this.q('[data-view=edit]');
    form.reset();
    form.elements.proposal.value = f.value;
    this.q('[data-original]').textContent = f.value;
    this.q('[data-reference]').hidden = true;
    this.open('edit', 'Corregir traducción');
    form.elements.proposal.focus({ preventScroll: true });
    this.spanishPending = this.spanish(f)
      .catch(() => '')
      .then((value) => {
        if (this.current !== current) return;
        current.spanish = value;
        this.q('[data-spanish]').textContent = value;
        this.q('[data-reference]').hidden = !value;
      });
  }
  async submit(form, mode) {
    if (form.dataset.view === 'login') {
      await api('login', { password: form.elements.password.value });
      form.reset();
      this.mode(true);
      if (this.resume) {
        const view = this.resume;
        this.resume = null;
        this.open(view, view === 'edit' ? 'Corregir traducción' : 'Propuestas pendientes');
        if (view === 'review') await this.review();
        return;
      }
      this.dialog.close();
      this.layout();
      return;
    }
    const proposal = mode === 'flag' ? '' : form.elements.proposal.value.trim();
    if (mode !== 'flag' && (!proposal || proposal === this.current.original))
      throw Error('Introduce una corrección o marca el texto para revisar.');
    await Promise.race([this.spanishPending, new Promise((resolve) => setTimeout(resolve, 1200))]);
    await api('save', { ...this.current, proposal, comment: form.elements.comment.value });
    this.dialog.close();
    const notice = this.q('[data-notice]');
    notice.textContent = 'Propuesta guardada';
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      notice.textContent = '';
    }, 2200);
    this.layout();
  }
  async review() {
    const { rows } = await api('list');
    this.rows = rows;
    const list = this.q('[data-rows]');
    list.replaceChildren();
    this.q('[data-all]').checked = false;
    for (const row of rows) {
      const article = document.createElement('article');
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = row.id;
      box.dataset.select = '';
      label.append(
        box,
        ' ' +
          row.route +
          ' · ' +
          (row.status === 'applying'
            ? 'Aplicación pendiente de confirmar'
            : row.proposal
              ? 'Corrección pendiente'
              : 'Marcada para revisar'),
      );
      article.append(label);
      const context = document.createElement('small');
      context.textContent =
        row.target
          .split('/')
          .filter((s) => s.startsWith('@'))
          .map((s) => {
            try {
              return decodeURIComponent(s.slice(1));
            } catch {
              return s;
            }
          })
          .join(' · ') || row.target;
      article.append(context);
      for (const [name, value] of [
        ['Islandés', row.original],
        ['Español', row.spanish],
        ['Propuesta', row.proposal],
        ['Comentario', row.comment],
      ]) {
        if (!value) continue;
        const p = document.createElement('p');
        p.textContent = name + ' · ' + value;
        article.append(p);
      }
      if (row.status === 'pending') {
        const input = document.createElement('textarea');
        input.value = row.proposal;
        input.maxLength = 12000;
        input.setAttribute('aria-label', 'Corrección revisada');
        const save = document.createElement('button');
        save.textContent = 'Guardar corrección revisada';
        save.onclick = () =>
          this.run(async () => {
            await api('resolve', { id: row.id, proposal: input.value });
            await this.review();
          });
        article.append(input, save);
      }
      list.append(article);
    }
    this.q('[data-status]').textContent = rows.length
      ? rows.length + ' pendientes.'
      : 'No quedan propuestas pendientes.';
  }
}
if (!customElements.get('translation-editor'))
  customElements.define('translation-editor', TranslationEditor);
