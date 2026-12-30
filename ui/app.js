'use strict';
const $ = (id) => document.getElementById(id);
const KEY = new URLSearchParams(location.hash.slice(1)).get('k') || '';
const LANES = 4;

async function api(op, body) {
  const r = await fetch('/api/' + op, { method: body === undefined ? 'GET' : 'POST', headers: { 'X-Key': KEY }, body: body === undefined || body instanceof Blob ? body : JSON.stringify(body) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

// ---------------------------------------------------------------- formatting

function size(n) {
  if (n < 1000) return n + ' B';
  const u = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 999.5 && i < 3);
  return n.toFixed(n < 10 ? 2 : n < 100 ? 1 : 0) + ' ' + u[i];
}
const link = (bps) => (bps >= 1e9 ? +(bps / 1e9).toFixed(1) + ' Gbps' : Math.round(bps / 1e6) + ' Mbps');
const files = (n) => n.toLocaleString() + (n === 1 ? ' file' : ' files');
function time(s) {
  if (!isFinite(s)) return '–';
  s = Math.ceil(s);
  if (s < 60) return s + ' s';
  if (s < 3600) return Math.floor(s / 60) + ' m ' + (s % 60) + ' s';
  return Math.floor(s / 3600) + ' h ' + Math.floor((s % 3600) / 60) + ' m';
}
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };

// -------------------------------------------------------------------- state

let S = null, chosen = localStorage.getItem('peer') || '', offline = false;
const queue = [];
let running = null;
const peer = () => S && S.peers.find((p) => p.id === chosen);
const live = (t) => t.state === 'sending' || t.state === 'receiving' || t.state === 'finishing';

async function poll() {
  try { S = await api('state'); offline = false; } catch (e) { offline = true; }
  if (S) {
    if (!peer() && S.peers.length === 1 && !running) chosen = S.peers[0].id;
    draw();
  }
  setTimeout(poll, S && S.transfers.some(live) ? 250 : 700);
}

function linkText(p) {
  const kinds = [p.myKind, p.kind].filter(Boolean), speeds = [p.mySpeed, p.speed].filter((x) => x > 0);
  if (!kinds.length || !speeds.length) return 'Connected';
  return (kinds.includes('Wi-Fi') ? 'Wi-Fi' : 'Ethernet') + ' ' + link(Math.min(...speeds));
}

function draw() {
  // PCs
  const sig = JSON.stringify([S.peers, chosen]);
  if ($('peers').dataset.sig !== sig) {
    $('peers').dataset.sig = sig;
    const had = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.peer : null;
    $('peers').replaceChildren(...(S.peers.length ? S.peers.map((p, i) => {
      const b = el('button', 'peer' + (p.id === chosen ? ' on' : ''));
      b.type = 'button'; b.dataset.peer = p.id; b.setAttribute('aria-pressed', p.id === chosen);
      b.append(el('i', '', String(i + 1).padStart(2, '0')), el('b', '', p.name), el('span', '', linkText(p)));
      b.onclick = () => { chosen = p.id; localStorage.setItem('peer', chosen); draw(); };
      if (p.trusted) {
        b.title = 'You have checked the code of this PC. Right-click to forget it.';
        b.oncontextmenu = (e) => { e.preventDefault(); api('forget', { id: p.id }); say('Canoe Drop will ask again before sharing files with ' + p.name); };
      }
      return b;
    }) : [(() => { const d = el('div', 'none'); d.append(el('b', '', 'Looking for PCs…'), 'Open Canoe Drop on your other PC. It shows up here by itself.'); return d; })()]));
    if (had) { const b = [...document.querySelectorAll('.peer')].find((x) => x.dataset.peer === had); if (b) b.focus(); }
  }
  put($('meName'), S.me.name); put($('meIp'), S.me.ip || 'No network');
  put($('meLink'), S.me.kind ? S.me.kind + ' ' + link(S.me.speed) : 'Not connected');

  // Numbers along the top
  const p = peer(), now = S.transfers.find(live);
  const flow = S.transfers.filter((t) => t.state === 'sending' || t.state === 'receiving').reduce((a, t) => a + t.rate, 0);
  put($('sTo'), p ? p.name : '–'); put($('sLink'), p ? linkText(p) : '–');
  put($('sSpeed'), flow ? size(flow) + '/s' : '–'); $('sSpeed').classList.toggle('live', flow > 0);
  put($('sLeft'), now && now.rate ? time((now.total - now.moved) / now.rate) : '–');

  // Drop area
  let title = 'Drop files or folders', sub = p ? 'They go straight to ' + p.name : S.peers.length ? 'Pick a PC on the left first' : 'Waiting for another PC';
  if (offline) { title = 'Canoe Drop has quit'; sub = 'Open it again to keep sending'; }
  else if (now) {
    title = Math.floor(now.total ? now.moved / now.total * 100 : 100) + '% ' + (now.dir === 'out' ? 'sent' : 'received');
    sub = now.title + (now.dir === 'out' ? ' to ' : ' from ') + now.peer;
  }
  put($('dropTitle'), title); put($('dropSub'), sub);
  art.target = now ? (now.total ? now.moved / now.total : 1) : null;
  art.back = !!now && now.dir === 'in';

  // Transfers
  put($('openFolder'), S.folder); $('openFolder').title = 'Open ' + S.folder;
  $('clear').hidden = !S.transfers.some((t) => ['done', 'failed', 'declined', 'cancelled'].includes(t.state));
  drawRows(); drawAsks();
}

const STATE = { finishing: 'Saving', declined: 'Declined', cancelled: 'Stopped', failed: 'Failed' };
function describe(t) {
  const who = (t.dir === 'out' ? 'To ' : 'From ') + t.peer;
  if (t.state === 'done') return `${who} · ${files(t.count)} · ${time(t.ms / 1000)}`;
  if (t.state === 'asking') return t.dir === 'out' ? `Waiting for ${t.peer} to accept${t.code ? ' · code ' + t.code : ''}` : `${who} · waiting for your answer`;
  if (t.state === 'starting') return `${who} · waiting for them to confirm code ${t.code}`;
  if (STATE[t.state]) return who + ' · ' + STATE[t.state] + (t.error ? ': ' + t.error : '');
  return `${who} · ${files(t.count)}`;
}
const rowsById = new Map();
function drawRows() {
  const box = $('rows'), seen = new Set();
  const list = queue.map((q) => ({ tid: q.key, dir: 'out', peer: q.peerName, title: q.title, count: q.files.length, total: q.total, moved: 0, state: 'queued', error: '' })).reverse().concat(S.transfers);
  list.forEach((t, i) => {
    seen.add(t.tid);
    let r = rowsById.get(t.tid);
    if (!r) {
      r = el('div', 'row'); r.num = el('i'); r.t = el('div', 't'); r.name = el('b'); r.info = el('span'); r.t.append(r.name, r.info);
      r.v = el('div', 'v'); r.v1 = el('div'); r.v2 = el('span'); r.v.append(r.v1, r.v2); r.b = el('button', 'btn'); r.b.type = 'button'; r.p = el('div', 'p');
      r.append(r.num, r.t, r.v, r.b, r.p); rowsById.set(t.tid, r);
    }
    if (box.children[i] !== r) box.insertBefore(r, box.children[i] || null);
    r.className = 'row' + (live(t) ? ' live' : '') + (t.state === 'failed' ? ' bad' : '');
    put(r.num, t.dir === 'out' ? 'OUT' : 'IN'); put(r.name, t.title);
    put(r.info, t.state === 'queued' ? 'To ' + t.peer + ' · next in line' : describe(t));
    put(r.v1, live(t) ? size(t.moved) + ' / ' + size(t.total) : size(t.total));
    put(r.v2, t.state === 'done' && t.ms > 0 && t.total ? size(t.total / Math.max(t.ms, 1) * 1000) + '/s' : t.rate ? size(t.rate) + '/s' : '');
    r.p.style.transform = `scaleX(${live(t) && t.total ? t.moved / t.total : 0})`;
    const act = t.state === 'queued' ? ['Remove', () => { const k = queue.findIndex((q) => q.key === t.tid); if (k >= 0) queue.splice(k, 1); draw(); }]
      : t.state === 'sending' || t.state === 'receiving' || (t.state === 'asking' && t.dir === 'out') ? ['Stop', () => api('cancel', { tid: t.tid })]
      : t.state === 'done' && t.dir === 'in' ? ['Show', () => api('open', { tid: t.tid })] : null;
    r.b.hidden = !act;
    if (act) { put(r.b, act[0]); r.b.onclick = act[1]; r.b.setAttribute('aria-label', act[0] + ' ' + t.title); }
  });
  for (const [k, r] of rowsById) if (!seen.has(k)) { r.remove(); rowsById.delete(k); }
  let e = box.querySelector('.empty');
  if (!list.length && !e) {
    const p = peer();
    e = el('div', 'empty', p && p.kind === 'Wi-Fi' && p.myKind === 'Wi-Fi'
      ? 'Both PCs are on Wi-Fi, so everything travels through the air twice. A network cable on either one can nearly double the speed.'
      : 'Nothing sent or received yet.');
    box.append(e);
  } else if (list.length && e) e.remove();
}

// ------------------------------------------------------------------- toasts

const asks = new Map();
function drawAsks() {
  const now = new Set();
  for (const t of S.transfers) {
    if (t.state !== 'asking' || (t.dir === 'out' && !t.confirm)) continue;
    now.add(t.tid);
    if (asks.has(t.tid)) continue;
    const box = el('div', 'toast'), txt = el('div', 'txt'), code = el('div', 'code'), acts = el('div', 'acts');
    code.append(el('span', 'cap', 'Same code there?'), el('b', '', t.code));
    if (t.dir === 'out') {
      txt.append(el('b', '', 'First time sending to ' + t.peer), el('p', '', 'Look at its screen. Send only if it shows this code.'));
      const yes = el('button', 'btn go', 'Same, send'), no = el('button', 'btn', 'Stop');
      yes.type = no.type = 'button';
      yes.onclick = () => { api('confirm', { tid: t.tid }); box.remove(); };
      no.onclick = () => { api('cancel', { tid: t.tid }); box.remove(); };
      acts.append(yes, no); box.append(txt, code, acts); $('toasts').append(box); asks.set(t.tid, box);
      continue;
    }
    txt.append(el('b', '', t.peer + ' wants to send ' + files(t.count) + ', ' + size(t.total)), el('p', '', t.title));
    const b = (label, cls, yes, always) => { const x = el('button', cls, label); x.type = 'button'; x.onclick = () => { api('answer', { tid: t.tid, yes, always }); box.remove(); }; return x; };
    const always = b('Always accept', 'btn', true, true); always.title = 'Accept from this PC now and without asking in future';
    acts.append(b('Accept', 'btn go', true, false), always, b('Decline', 'btn', false, false));
    box.append(txt, code, acts); $('toasts').append(box); asks.set(t.tid, box);
  }
  for (const [k, b] of asks) if (!now.has(k)) { b.remove(); asks.delete(k); }
}
let noteTimer = 0, note = null;
function say(text) {
  if (note) note.remove();
  note = el('div', 'toast'); note.append(el('b', '', text)); $('toasts').append(note);
  clearTimeout(noteTimer); noteTimer = setTimeout(() => { note.remove(); note = null; }, 5000);
}

// ------------------------------------------------------------------ sending

let made = 0;
function add(list, dirs) {
  const p = peer();
  if (!p) { say(S && S.peers.length ? 'Pick a PC on the left first' : 'No other PC found yet'); return; }
  // Two dropped items can share a name; keep both.
  const used = new Set();
  for (const f of list) {
    let path = f.path;
    for (let i = 2; used.has(path.toLowerCase()); i++) path = f.path.replace(/(\.[^./]*)?$/, ` (${i})$1`);
    used.add(path.toLowerCase()); f.path = path;
  }
  if (!list.length && !dirs.length) return;
  const tops = [...new Set(list.map((f) => f.path).concat(dirs).map((x) => x.split('/')[0]))];
  queue.push({ key: 'q' + made++, peer: p.id, peerName: p.name, files: list, dirs, total: list.reduce((a, f) => a + f.file.size, 0), title: tops.length === 1 ? tops[0] : tops[0] + ' + ' + (tops.length - 1) + ' more' });
  draw(); pump();
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function pump() {
  if (running || !queue.length) return;
  const job = running = queue.shift();
  try {
    const r = await api('send', { peer: job.peer, dirs: job.dirs, files: job.files.map((f) => [f.path, f.file.size, f.file.lastModified || 0]) });
    if (r.error) { say(r.error); return; }
    job.tid = r.tid;
    const state = async () => { const t = (await api('state')).transfers.find((x) => x.tid === job.tid); return t ? t.state : 'gone'; };
    let s;
    while ((s = await state()) === 'asking') await wait(150);
    if (s === 'sending') await Promise.all(Array.from({ length: LANES }, (_, lane) => sendLane(job, lane)));
    while (['sending', 'finishing'].includes(await state())) await wait(250);
  } catch (e) { say('Could not send ' + job.title); }
  finally { running = null; pump(); }
}

async function sendLane(job, lane) {
  let c = await api('next?tid=' + job.tid);
  let failures = 0;
  while (c.status === 'ok') {
    const body = new Blob(c.segs.map(([i, off, len]) => job.files[i].file.slice(off, off + len)));
    let r;
    try { r = await api(`push?tid=${job.tid}&n=${c.n}&lane=${lane}`, body); }
    catch (e) {
      // The browser could not read the file: it was changed, moved or is locked.
      if (++failures < 4) { await wait(400); continue; }
      const f = job.files[c.segs[0][0]];
      await api('fail', { tid: job.tid, error: 'Could not read ' + f.path + '. It may have changed or be open in another program.' });
      return;
    }
    if (r.status === 'retry') continue;
    failures = 0;
    c = r;
  }
}

async function walk(entry, base, list, dirs) {
  const path = base + entry.name;
  if (entry.isFile) { list.push({ path, file: await new Promise((ok, no) => entry.file(ok, no)) }); return; }
  dirs.push(path);
  const reader = entry.createReader();
  for (;;) {
    const part = await new Promise((ok, no) => reader.readEntries(ok, no));
    if (!part.length) return;
    for (const e of part) await walk(e, path + '/', list, dirs);
  }
}

addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; $('drop').classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', async (e) => {
  e.preventDefault(); $('drop').classList.remove('over');
  // Both have to be read before the first await: the drop's contents are gone after that.
  const items = [...e.dataTransfer.items].filter((i) => i.kind === 'file').map((i) => ({ entry: i.webkitGetAsEntry(), file: i.getAsFile() }));
  const list = [], dirs = [];
  try { for (const x of items) if (x.entry) await walk(x.entry, '', list, dirs); else if (x.file) list.push({ path: x.file.name, file: x.file }); }
  catch (err) { say('Could not read everything in there, so nothing was sent'); return; }
  add(list, dirs);
});
$('pickFiles').onclick = () => $('inFiles').click();
$('pickFolder').onclick = () => $('inFolder').click();
for (const id of ['inFiles', 'inFolder']) $(id).onchange = (e) => { add([...e.target.files].map((f) => ({ path: f.webkitRelativePath || f.name, file: f })), []); e.target.value = ''; };
addEventListener('beforeunload', (e) => { if (running || queue.length) e.preventDefault(); });

// ------------------------------------------------------------ small controls

$('clear').onclick = () => api('clear', {});
$('openFolder').onclick = () => api('open', {});
$('changeFolder').onclick = () => api('folder', {});
const showAdd = (on) => { $('addForm').hidden = !on; $('addBtn').hidden = on; put($('addErr'), ''); if (on) $('addr').focus(); };
$('addBtn').onclick = () => showAdd(true);
$('addCancel').onclick = () => showAdd(false);
$('addForm').onsubmit = async (e) => {
  e.preventDefault(); put($('addErr'), 'Connecting…');
  const r = await api('connect', { address: $('addr').value }).catch(() => ({ error: 'Canoe Drop is not running' }));
  if (r.error) { put($('addErr'), r.error); return; }
  chosen = r.id; localStorage.setItem('peer', chosen); showAdd(false);
};

// ------------------------------------- the dot canoe, which carries progress

const art = { target: null, back: false, x: 0.5, lit: 0 };
(() => {
  const cv = $('art'), g = cv.getContext('2d'), STEP = 7, still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let w = 0, h = 0, last = 0;
  new ResizeObserver(() => {
    const d = devicePixelRatio || 1; w = cv.clientWidth; h = cv.clientHeight;
    cv.width = w * d; cv.height = h * d; g.setTransform(d, 0, 0, d, 0, 0); last = 0;
  }).observe(cv);
  // Half the hull, seen from the side: top and bottom row for each column out from the middle.
  const HULL = [[0, 4], [0, 4], [0, 4], [0, 4], [0, 4], [0, 4], [0, 4], [0, 3], [0, 3], [0, 3], [-1, 3], [-1, 2], [-1, 2], [-2, 1], [-2, 0], [-3, -1]];
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden || !w || now - last < (still ? 500 : 33)) return;
    last = now;
    const t = still ? 0 : now / 1000, cols = Math.floor(w / STEP), rows = Math.floor(h / STEP), sea = Math.round(rows * 0.7);
    const busy = art.target !== null, goal = busy ? 0.1 + 0.8 * (art.back ? 1 - art.target : art.target) : 0.72;
    art.x += (goal - art.x) * (still ? 1 : 0.06);
    art.lit += ((busy ? 1 : 0) - art.lit) * 0.08;
    const cx = Math.round(art.x * cols), wave = (i, l) => Math.sin(i * 0.16 - t * 1.1 + l * 0.8) * 1.2 + Math.sin(i * 0.07 + t * 0.6 + l * 1.9) * 0.9;
    const bob = Math.round(wave(cx, 0) * 0.7), top = sea - 1 + bob;
    g.clearRect(0, 0, w, h);
    for (let j = Math.max(0, sea - 7); j < rows; j++) for (let i = 0; i < cols; i++) {
      const o = Math.abs(i - cx), c = HULL[o];
      let a = 0, lime = false;
      if (c && j - top >= c[0] && j - top <= c[1]) { a = j - top === c[0] ? 1 : 0.8; }
      else if (j >= sea - 2) {
        const depth = (j - sea) / Math.max(1, rows - sea), line = ((j - sea + wave(i, (j - sea) * 0.35)) % 3 + 3) % 3;
        a = 0.07 + 0.3 * Math.max(0, 1 - Math.abs(line - 1.5) / 0.9) * (1 - depth * 0.45);
        if (j < sea + wave(i, 0)) a = 0;
        // The part already travelled lights up.
        const passed = art.back ? i > cx : i < cx;
        if (a && passed && art.lit > 0.02) { lime = true; a = a * (1 + 1.1 * art.lit); }
      }
      if (!a) continue;
      g.globalAlpha = Math.min(1, a);
      g.fillStyle = lime ? '#c6f432' : '#ececec';
      const r = c && a >= 0.8 ? 3.4 : 2.2;
      g.fillRect(i * STEP + (STEP - r) / 2, j * STEP + (STEP - r) / 2, r, r);
    }
  }
  requestAnimationFrame(frame);
})();

poll();
