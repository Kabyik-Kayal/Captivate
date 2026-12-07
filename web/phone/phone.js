// Phone view: audience captions on a personal device. View-only; all cue text via textContent.
import { connect } from '../shared/client.js';
import { cueView } from '../projector/view.js';
import {
  COLORS,
  chooseLang,
  clampDim,
  clampFont,
  directionOf,
  langLabel,
  parseColor,
} from './phone-logic.js';

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const caption = $('caption');
const stage = $('stage');
const status = $('status');
const hint = $('hint');
const drawer = $('drawer');
const gear = $('gear');
const sizeInput = /** @type {HTMLInputElement} */ ($('size'));
const dimInput = /** @type {HTMLInputElement} */ ($('dim'));
const colorBtn = $('color');
const langsEl = $('langs');

const KEY = 'captivate.phone.';
const store = {
  /** @param {string} k */
  get(k) {
    try {
      return localStorage.getItem(KEY + k);
    } catch {
      return null;
    }
  },
  /** @param {string} k @param {string} v */
  set(k, v) {
    try {
      localStorage.setItem(KEY + k, v);
    } catch {
      /* storage unavailable */
    }
  },
};

/** @type {any} */ let show = null;
/** @type {any} */ let state = null;
let connected = false;
let size = clampFont(store.get('size'));
let dim = clampDim(store.get('dim'));
let color = parseColor(store.get('color'));
/** @type {string | undefined} */
let lang;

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

function applySettings() {
  const root = document.documentElement.style;
  root.setProperty('--size', `${size}px`);
  root.setProperty('--dim', String(dim / 100));
  root.setProperty('--fg', COLORS[color]);
  sizeInput.value = String(size);
  dimInput.value = String(dim);
  $('size-out').textContent = `${size}px`;
  $('dim-out').textContent = `${dim}%`;
  colorBtn.textContent = color === 'amber' ? 'Amber (tap for off-white)' : 'Off-white (tap for amber)';
}

function renderDirection() {
  const d = connected ? directionOf(show, state) : null;
  for (const seg of document.querySelectorAll('.seg')) {
    seg.classList.toggle('on', !!d && /** @type {HTMLElement} */ (seg).dataset.seg === d.segment);
  }
  hint.textContent = d?.hint ?? ' ';
}

function renderCaption() {
  caption.replaceChildren();
  caption.className = '';
  const live = connected && show && state;
  stage.classList.toggle('offline', !connected);
  status.hidden = connected;
  renderDirection();
  if (!live) return;
  // Phones never show drafts and show exactly one language; alignment is ignored (always left).
  const v = cueView(show, state, { langs: lang ? [lang] : [], drafts: false, scale: 1, pos: 'bottom' });
  if (v.kind === 'blank') return;
  caption.classList.add(`kind-${v.kind}`);
  if (v.deliveryClass) caption.classList.add(v.deliveryClass);
  if (v.speaker) {
    const head = el('div', 'head');
    const name = el('span', 'speaker', v.speaker.text);
    name.style.color = v.speaker.color;
    head.append(name);
    if (v.marker) head.append(el('span', 'tag', v.marker));
    caption.append(head);
  } else if (v.marker) {
    caption.append(el('div', 'head tag', v.marker));
  }
  if (v.text !== undefined) caption.append(el('div', 'text line', v.text));
  v.blocks.forEach((b, i) => {
    const block = el('div', i > 0 ? 'block second' : 'block');
    for (const line of b.lines) block.append(el('div', 'line', line));
    caption.append(block);
  });
  caption.scrollTop = 0;
}

function buildLangs() {
  langsEl.replaceChildren();
  const locales = show?.production?.locales ?? [];
  for (const loc of locales) {
    const b = el('button', undefined, langLabel(loc));
    b.setAttribute('type', 'button');
    b.setAttribute('aria-pressed', String(loc === lang));
    b.setAttribute('lang', loc);
    b.addEventListener('click', () => {
      lang = loc;
      store.set('lang', loc);
      buildLangs();
      renderCaption();
    });
    langsEl.append(b);
  }
}

sizeInput.addEventListener('input', () => {
  size = clampFont(sizeInput.value);
  store.set('size', String(size));
  applySettings();
});
dimInput.addEventListener('input', () => {
  dim = clampDim(dimInput.value);
  store.set('dim', String(dim));
  applySettings();
});
colorBtn.addEventListener('click', () => {
  color = color === 'amber' ? 'offwhite' : 'amber';
  store.set('color', color);
  applySettings();
});

/** @param {boolean} open */
function setDrawer(open) {
  drawer.hidden = !open;
  gear.setAttribute('aria-expanded', String(open));
}
gear.addEventListener('click', () => setDrawer(drawer.hidden));
$('close').addEventListener('click', () => setDrawer(false));

// Keep the screen on. Needs a user gesture, hence the start overlay.
/** @type {any} */ let wakeLock = null;
/** @type {HTMLVideoElement | null} */ let video = null;
let keepAwake = false;

function startVideoFallback() {
  if (!video) {
    video = document.createElement('video');
    video.id = 'keepawake';
    video.muted = true;
    video.loop = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('muted', '');
    video.setAttribute('aria-hidden', 'true');
    video.src = 'keepawake.mp4';
    document.body.append(video);
  }
  video.play().catch(() => {});
}

async function acquireWakeLock() {
  const nav = /** @type {any} */ (navigator);
  if (nav.wakeLock && window.isSecureContext) {
    try {
      wakeLock = await nav.wakeLock.request('screen');
      wakeLock.addEventListener?.('release', () => (wakeLock = null));
      return;
    } catch {
      /* fall through to the video loop */
    }
  }
  startVideoFallback();
}

$('start').addEventListener('click', () => {
  $('start').hidden = true;
  keepAwake = true;
  acquireWakeLock();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !keepAwake) return;
  if (video) video.play().catch(() => {});
  else if (!wakeLock) acquireWakeLock();
});

applySettings();
renderCaption();
connect({
  onShow(s) {
    show = s;
    const locales = s?.production?.locales ?? [];
    lang = chooseLang(locales, new URLSearchParams(location.search).get('lang'), store.get('lang'));
    buildLangs();
    renderCaption();
  },
  onState(s) {
    state = s;
    renderCaption();
  },
  onStatus(ok) {
    connected = ok;
    if (!ok) state = null; // never leave stale text up
    renderCaption();
  },
});
