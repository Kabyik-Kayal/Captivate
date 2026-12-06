import { connect } from '/shared/client.js';
import { formatElapsed, searchCues } from './search.js';

/** @type {any} */
let show = null;
/** @type {any} */
let state = null;
let cueSince = Date.now();
let lastCue = -1;
let toastTimer = 0;

const $ = (id) => document.getElementById(id);
const els = {
  title: $('show-title'), scene: $('scene'), clients: $('clients'), clock: $('clock'),
  bDisc: $('b-disc'), bBlack: $('b-black'), bNote: $('b-note'), bReh: $('b-reh'),
  livePos: $('live-pos'), liveTimer: $('live-timer'), liveBody: $('live-body'), noteBanner: $('note-banner'),
  nextPos: $('next-pos'), nextBody: $('next-body'), later: $('later-list'),
  blackoutBar: $('blackout-bar'), toast: $('toast'),
  search: $('search'), searchInput: $('search-input'), searchResults: $('search-results'),
  noteBox: $('note-box'), noteInput: $('note-input'),
};

// ---- connection ----------------------------------------------------------
const conn = connect({
  onShow(s) { show = s; render(); },
  onState(s) {
    if (s.cue !== lastCue) { lastCue = s.cue; cueSince = Date.now(); }
    state = s;
    render();
  },
  onClients(n) { els.clients.textContent = `${n} client${n === 1 ? '' : 's'}`; },
  onError(m) { toast(m); },
  onStatus(up) { els.bDisc.classList.toggle('ok', up); },
});

function send(msg) {
  if (!conn.send(msg)) toast('Not connected - command not sent');
}

function toast(text) {
  els.toast.textContent = text;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (els.toast.hidden = true), 2500);
}

// ---- rendering (textContent only; cue text is never parsed as HTML) --------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderCue(cue) {
  const root = el('div');
  if (!cue) { root.appendChild(el('div', 'empty', '- end of show -')); return root; }
  const cast = show.production.cast;
  if (cue.type === 'dialogue') {
    const head = el('div', 'head');
    const m = cast[cue.speaker];
    const sp = el('span', 'speaker', m?.label || cue.speaker);
    if (m?.color) sp.style.color = m.color;
    head.appendChild(sp);
    head.appendChild(el('span', 'tag', `[${cue.zone}]${cue.delivery !== 'normal' ? ` (${cue.delivery})` : ''}`));
    head.appendChild(el('span', 'id', cue.id));
    root.appendChild(head);
    for (const loc of show.production.locales) {
      const t = cue.tracks[loc];
      if (!t) continue;
      const row = el('div', 'track');
      row.appendChild(el('span', t.draft ? 'loc draft' : 'loc', loc.split('-')[0] + (t.draft ? '~' : '')));
      row.appendChild(el('span', 'lines', t.lines.join('\n')));
      row.lastChild.style.whiteSpace = 'pre-line';
      root.appendChild(row);
    }
  } else {
    const head = el('div', 'head');
    head.appendChild(el('span', 'id', cue.id));
    if (cue.zone) head.appendChild(el('span', 'tag', `[${cue.zone}]`));
    root.appendChild(head);
    const row = el('div', 'nontext');
    row.appendChild(el('span', 'kind', cue.type === 'sound' ? '~' : '!'));
    row.appendChild(document.createTextNode(cue.text));
    root.appendChild(row);
  }
  return root;
}

function setBody(container, node) {
  container.replaceChildren(node);
}

function render() {
  if (!show) return;
  els.title.textContent = show.production.title;
  if (!state) return;
  const cues = show.cues;
  const i = state.cue;
  const cur = cues[i];
  els.scene.textContent = cur?.scene ?? '';
  els.livePos.textContent = `${i + 1} / ${cues.length}`;
  setBody(els.liveBody, renderCue(cur));
  els.nextPos.textContent = cues[i + 1] ? `${i + 2} / ${cues.length}` : '';
  setBody(els.nextBody, renderCue(cues[i + 1]));
  els.later.replaceChildren(
    ...[2, 3, 4].map((d) => {
      const li = el('li');
      li.appendChild(cues[i + d] ? renderCue(cues[i + d]) : el('div', 'empty', ''));
      return li;
    }),
  );
  els.bBlack.hidden = !state.blackout;
  els.blackoutBar.hidden = !state.blackout;
  els.bNote.hidden = state.note === null;
  els.bReh.hidden = !state.rehearsal;
  els.noteBanner.hidden = state.note === null;
  els.noteBanner.textContent = state.note ?? '';
}

// ---- clock ---------------------------------------------------------------
function tick() {
  els.clock.textContent = new Date().toLocaleTimeString('en-GB');
  els.liveTimer.textContent = state ? `live ${formatElapsed(Date.now() - cueSince)}` : '';
}
setInterval(tick, 500);
tick();

// ---- search overlay ------------------------------------------------------
let results = [];
let sel = 0;

function openSearch() {
  if (!show) return;
  els.search.hidden = false;
  els.searchInput.value = '';
  runSearch();
  els.searchInput.focus();
}
function closeSearch() {
  els.search.hidden = true;
  els.searchInput.blur();
}
function runSearch() {
  results = searchCues(show.cues, show.production.cast, els.searchInput.value);
  sel = Math.max(0, results.indexOf(state?.cue ?? 0));
  if (els.searchInput.value.trim() !== '') sel = 0;
  drawResults();
}
function drawResults() {
  els.searchResults.replaceChildren(
    ...results.map((idx, n) => {
      const cue = show.cues[idx];
      const li = el('li', (n === sel ? 'sel ' : '') + (idx === state?.cue ? 'cur' : ''));
      li.appendChild(el('span', 'rid', cue.id));
      li.appendChild(el('span', 'rsp', cue.speaker ?? (cue.type === 'sound' ? '~' : '!')));
      const text = cue.text ?? Object.values(cue.tracks).map((t) => t.lines.join(' / ')).join('  |  ');
      li.appendChild(el('span', 'rtx', text));
      li.addEventListener('mousedown', (e) => { e.preventDefault(); jump(idx); });
      return li;
    }),
  );
  els.searchResults.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}
function jump(idx) {
  send({ t: 'goto', cueId: show.cues[idx].id });
  closeSearch();
}
els.searchInput.addEventListener('input', runSearch);
els.searchInput.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); if (results.length) { sel = (sel + 1) % results.length; drawResults(); } }
  else if (e.key === 'ArrowUp') { e.preventDefault(); if (results.length) { sel = (sel - 1 + results.length) % results.length; drawResults(); } }
  else if (e.key === 'Enter') { e.preventDefault(); if (results.length) jump(results[sel]); }
});

// ---- note overlay --------------------------------------------------------
function openNote() {
  els.noteBox.hidden = false;
  els.noteInput.value = state?.note ?? '';
  els.noteInput.focus();
  els.noteInput.select();
}
function closeNote() {
  els.noteBox.hidden = true;
  els.noteInput.blur();
}
els.noteInput.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Escape') { e.preventDefault(); closeNote(); }
  else if (e.key === 'Enter') {
    e.preventDefault();
    const text = els.noteInput.value.trim();
    send({ t: 'note', text: text === '' ? null : text });
    closeNote();
  }
});

// ---- global keys (ignored while typing in an overlay) ---------------------
document.addEventListener('keydown', (e) => {
  if (!els.search.hidden || !els.noteBox.hidden) return;
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  switch (e.key) {
    case ' ':
    case 'ArrowRight':
      e.preventDefault();
      if (!e.repeat) send({ t: 'next' });
      break;
    case 'Backspace':
    case 'ArrowLeft':
      e.preventDefault();
      if (!e.repeat) send({ t: 'prev' });
      break;
    case 'b': case 'B':
      e.preventDefault();
      if (!e.repeat) send({ t: 'blackout' });
      break;
    case '/':
      e.preventDefault();
      openSearch();
      break;
    case 't': case 'T':
      e.preventDefault();
      openNote();
      break;
    case 'r': case 'R':
      e.preventDefault();
      if (!e.repeat) send({ t: 'rehearsal', on: !(state && state.rehearsal) });
      break;
  }
});
