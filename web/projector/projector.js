// Projector: full-screen audience captions. View-only; all text via textContent.
import { connect } from '../shared/client.js';
import { cueView, parseOptions, clampScale } from './view.js';

const band = /** @type {HTMLElement} */ (document.getElementById('band'));
const statusEl = /** @type {HTMLElement} */ (document.getElementById('status'));
const readout = /** @type {HTMLElement} */ (document.getElementById('readout'));

const MIN_FIT = 0.5;
const MAX_HEIGHT_FRAC = 0.45;

/** @type {any} */ let show = null;
/** @type {any} */ let state = null;
let connected = false;
/** @type {ReturnType<typeof parseOptions>} */
let opts = { langs: [], drafts: false, scale: 1, pos: 'bottom' };
/** @type {ReturnType<typeof setTimeout> | undefined} */
let readoutTimer;

const store = {
  /** @param {string} k */
  get(k) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  /** @param {string} k @param {string} v */
  set(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* storage unavailable */
    }
  },
};

/** URL params win over localStorage; storage wins over defaults. */
function resolveOptions() {
  const locales = show?.production?.locales ?? [];
  const url = new URLSearchParams(location.search);
  opts = parseOptions(location.search, locales);
  if (!url.has('scale')) {
    const s = Number(store.get('captivate.scale'));
    if (store.get('captivate.scale') !== null && Number.isFinite(s)) opts.scale = clampScale(s);
  }
  if (!url.has('pos')) {
    const p = store.get('captivate.pos');
    if (p === 'top' || p === 'bottom') opts.pos = p;
  }
}

/**
 * @param {string} tag
 * @param {string} [cls]
 * @param {string} [text]
 */
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function render() {
  band.replaceChildren();
  band.className = opts.pos;
  if (!connected || !show || !state) return;
  const v = cueView(show, state, opts);
  if (v.kind === 'blank') return;
  band.classList.add(v.align, `kind-${v.kind}`);
  if (v.deliveryClass) band.classList.add(v.deliveryClass);

  if (v.speaker) {
    const head = el('div', 'head');
    const name = el('span', 'speaker', v.speaker.text);
    name.style.color = v.speaker.color;
    head.append(name);
    if (v.marker) head.append(el('span', 'tag', v.marker));
    band.append(head);
  } else if (v.marker) {
    band.append(el('div', 'head tag', v.marker));
  }
  if (v.text !== undefined) band.append(el('div', 'text line', v.text));
  v.blocks.forEach((b, i) => {
    const block = el('div', i > 0 ? 'block second' : 'block');
    b.lines.forEach((line, j) => {
      const row = el('div', 'line');
      if (b.draft && j === 0) row.append(el('span', 'draft-tag', 'DRAFT'));
      row.append(document.createTextNode(line));
      block.append(row);
    });
    band.append(block);
  });
  fit();
}

/** Shrink the font step-wise until the band fits its width and max height. Never cuts text. */
function fit() {
  const base = window.innerHeight * 0.08 * opts.scale;
  const maxH = window.innerHeight * MAX_HEIGHT_FRAC;
  band.classList.add('nowrap');
  let f = 1;
  const apply = () => (band.style.fontSize = `${base * f}px`);
  apply();
  // Measure the text itself: scrollWidth misses right-aligned text overflowing to the left.
  const tooWide = () => {
    const box = band.getBoundingClientRect();
    for (const node of band.querySelectorAll('.head, .line')) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.left < box.left - 1 || r.right > box.right + 1) return true;
    }
    return false;
  };
  const overflows = () => band.scrollHeight > maxH || tooWide();
  while (overflows() && f > MIN_FIT) {
    f = Math.max(MIN_FIT, f - 0.05);
    apply();
  }
  // At the floor, wrap rather than overflow the screen.
  if (overflows()) band.classList.remove('nowrap');
}

/** @param {string} text */
function showReadout(text) {
  readout.textContent = text;
  readout.hidden = false;
  clearTimeout(readoutTimer);
  readoutTimer = setTimeout(() => (readout.hidden = true), 1500);
}

/** @param {number} n */
function setScale(n) {
  opts.scale = Math.round(clampScale(n) * 10) / 10;
  store.set('captivate.scale', String(opts.scale));
  showReadout(`size ${opts.scale.toFixed(1)}`);
  render();
}

function togglePos() {
  opts.pos = opts.pos === 'top' ? 'bottom' : 'top';
  store.set('captivate.pos', opts.pos);
  showReadout(`position ${opts.pos}`);
  render();
}

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'f') {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  } else if (k === '+' || k === '=') setScale(opts.scale + 0.1);
  else if (k === '-' || k === '_') setScale(opts.scale - 0.1);
  else if (k === 'p') togglePos();
});

window.addEventListener('resize', render);

resolveOptions();
render();
connect({
  onShow(s) {
    show = s;
    // Only the language choice depends on the show; keep size/position set with the keys.
    const p = parseOptions(location.search, s?.production?.locales ?? []);
    opts.langs = p.langs;
    opts.drafts = p.drafts;
    render();
  },
  onState(s) {
    state = s;
    render();
  },
  onStatus(ok) {
    connected = ok;
    statusEl.hidden = ok;
    if (!ok) state = null; // never leave stale text up
    render();
  },
});
statusEl.hidden = false;
