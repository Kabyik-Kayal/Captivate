const $ = (id) => document.getElementById(id);
const api = window.captivate;
let file;

function setText(el, text) {
  el.textContent = text;
  el.hidden = !text;
}

async function select(path) {
  file = path;
  $('file').textContent = path;
  setText($('error'), '');
  const r = await api.checkShow(path);
  const lines = r.diagnostics.join('\n');
  setText($('diag'), lines);
  $('file').textContent = r.ok ? `${r.title} · ${r.cues} cues · ${path}` : `${path} has errors, fix them before starting`;
  $('start').disabled = !r.ok;
}

$('open').onclick = async () => {
  const p = await api.pickShow();
  if (p) await select(p);
};
$('sample').onclick = async () => select(await api.samplePath());

$('start').onclick = async () => {
  if (!file) return;
  $('start').disabled = true;
  const r = await api.start(file, { fresh: $('fresh').checked });
  $('start').disabled = false;
  if (!r.ok) return setText($('error'), r.error);
  const info = r.info;
  $('pick').hidden = true;
  $('live').hidden = false;
  $('title').textContent = info.title;
  $('startup').textContent = info.startup;
  setText($('warns'), info.warnings.join('\n'));
  $('phonehelp').textContent = info.phones.length
    ? 'Phones join the same Wi-Fi as this laptop, turn mobile data off, then scan the code. Windows must allow inbound TCP ' + info.port + ' on the Private network profile.'
    : 'No network address found. Connect this laptop to the venue Wi-Fi or hotspot, then start again.';
  const box = $('phones');
  box.replaceChildren();
  for (const p of info.phones) {
    const div = document.createElement('div');
    div.className = 'phone';
    const img = document.createElement('div');
    img.innerHTML = p.qr;
    const a = document.createElement('a');
    a.textContent = p.url;
    a.tabIndex = 0;
    a.onclick = () => api.openExternal(p.url);
    div.append(img.firstElementChild ?? img, a);
    box.append(div);
  }
};

$('operator').onclick = () => api.openOperator();
$('projector').onclick = () => api.openProjector();
$('stop').onclick = async () => {
  await api.stop();
  $('live').hidden = true;
  $('pick').hidden = false;
};

api.settings().then((s) => {
  if (s.lastShow) select(s.lastShow);
});
