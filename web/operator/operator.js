import { connect } from '/shared/client.js';
import { formatElapsed, searchCues } from './search.js';

/** @type {any} */
let show = null;
/** @type {any} */
let state = null;
let cueSince = Date.now();
let lastCue = -1;
let toastTimer = 0;
/** @type {any} */
let follow = null;

const $ = (id) => document.getElementById(id);
const els = {
  title: $('show-title'), scene: $('scene'), clients: $('clients'), clock: $('clock'),
  bDisc: $('b-disc'), bBlack: $('b-black'), bNote: $('b-note'), bReh: $('b-reh'),
  livePos: $('live-pos'), liveTimer: $('live-timer'), liveBody: $('live-body'), noteBanner: $('note-banner'),
  nextPos: $('next-pos'), nextBody: $('next-body'), later: $('later-list'),
  blackoutBar: $('blackout-bar'), toast: $('toast'),
  search: $('search'), searchInput: $('search-input'), searchResults: $('search-results'),
  noteBox: $('note-box'), noteInput: $('note-input'),
  bFollow: $('b-follow'), meterBar: $('meter-bar'), heardText: $('heard-text'), heardAuto: $('heard-auto'),
  audioBox: $('audio-box'), audioCurrent: $('audio-current'),
};

// ---- connection ----------------------------------------------------------
const conn = connect({
  onShow(s) { show = s; render(); },
  onState(s) {
    if (s.cue !== lastCue) { lastCue = s.cue; cueSince = Date.now(); }
    state = s;
    render();
  },
  onFollow(info) { follow = info; renderFollow(); },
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

// ---- speech follow -------------------------------------------------------
// The server only sends `follow` messages to operator sockets, and only when started with --follow.
function renderFollow() {
  const f = follow;
  const status = !f || !f.on ? 'off' : f.status;
  const kind = status === 'off' ? 'off' : status === 'following' ? 'following' : status === 'error' ? 'error' : 'warn';
  els.bFollow.dataset.state = kind;
  els.bFollow.textContent = `FOLLOW ${status.toUpperCase()}`;
  els.bFollow.title = f?.error ?? '';
  els.heardText.textContent = `heard: ${f && f.heard ? f.heard : '-'}`;
  els.heardAuto.textContent = f && f.reason ? `auto: ${f.reason} ${Number(f.moveConfidence ?? 0).toFixed(2)}` : '';
}
renderFollow();

// ---- audio source (tab/screen audio or microphone -> 16 kHz PCM over the websocket) ----
/** @type {{ kind: string, ctx: AudioContext, stream: MediaStream, node: AudioWorkletNode } | null} */
let audio = null;

function setMeter(v) {
  els.meterBar.style.width = `${Math.round(Math.max(0, Math.min(1, v)) * 100)}%`;
}

async function stopAudio() {
  const a = audio;
  audio = null;
  if (!a) { setMeter(0); return; }
  a.node.port.onmessage = null;
  a.node.disconnect();
  for (const t of a.stream.getTracks()) t.stop();
  await a.ctx.close().catch(() => {});
  setMeter(0);
}

async function startAudio(kind) {
  await stopAudio();
  let stream;
  try {
    if (kind === 'tab') {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      for (const t of stream.getVideoTracks()) { t.stop(); stream.removeTrack(t); }
      if (stream.getAudioTracks().length === 0) {
        toast('No audio shared - tick "Share tab audio" in the picker');
        return;
      }
    } else {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    }
  } catch (e) {
    toast(e && e.name === 'NotAllowedError' ? 'Audio permission denied' : `Audio source failed: ${e && e.message ? e.message : e}`);
    return;
  }
  try {
    const ctx = new AudioContext();
    await ctx.audioWorklet.addModule('pcm-worklet.js');
    await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    // No output and not connected to ctx.destination: nothing is played back (no echo).
    const node = new AudioWorkletNode(ctx, 'pcm-downsampler', { numberOfInputs: 1, numberOfOutputs: 0 });
    node.port.onmessage = (ev) => {
      const frame = new Int16Array(ev.data);
      let sum = 0;
      for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
      setMeter(Math.min(1, Math.sqrt(sum / frame.length) / 10000));
      conn.sendBinary(frame);
    };
    src.connect(node);
    audio = { kind, ctx, stream, node };
    for (const t of stream.getAudioTracks()) t.addEventListener('ended', () => { if (audio && audio.stream === stream) { toast('Audio source ended'); stopAudio(); } });
    toast(kind === 'tab' ? 'Streaming tab audio' : 'Streaming microphone');
  } catch (e) {
    for (const t of stream.getTracks()) t.stop();
    toast(`Audio setup failed: ${e && e.message ? e.message : e}`);
  }
}

function openAudio() {
  els.audioCurrent.textContent = audio ? `Now streaming: ${audio.kind === 'tab' ? 'tab or screen audio' : 'microphone'}` : 'No audio source.';
  els.audioBox.hidden = false;
  $('audio-tab').focus();
}
function closeAudio() {
  els.audioBox.hidden = true;
}
function chooseAudio(kind) {
  closeAudio();
  if (kind === 'stop') { stopAudio(); return; }
  if (!follow) { toast('Speech follow is not available (start the server with --follow, or wait for the connection)'); return; }
  startAudio(kind);
}
$('audio-tab').addEventListener('click', () => chooseAudio('tab'));
$('audio-mic').addEventListener('click', () => chooseAudio('mic'));
$('audio-stop').addEventListener('click', () => chooseAudio('stop'));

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
  if (!els.audioBox.hidden) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); closeAudio(); }
    else if (e.key === '1') { e.preventDefault(); chooseAudio('tab'); }
    else if (e.key === '2') { e.preventDefault(); chooseAudio('mic'); }
    else if (e.key === '3') { e.preventDefault(); chooseAudio('stop'); }
    return;
  }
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
    case 'f': case 'F':
      e.preventDefault();
      if (!e.repeat) send({ t: 'follow', on: !(follow && follow.on) });
      break;
    case 'l': case 'L':
      e.preventDefault();
      openAudio();
      break;
    case 'r': case 'R':
      e.preventDefault();
      if (!e.repeat) send({ t: 'rehearsal', on: !(state && state.rehearsal) });
      break;
  }
});
