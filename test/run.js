// Runs two copies of the app on this PC and sends real files between them.
// node test/run.js [size of the big file in MB]
// CANOE_EXE=path tests another build.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), net = require('net'), tls = require('tls');
const crypto = require('crypto'), assert = require('assert');
const { spawn, execFileSync } = require('child_process');

const EXE = path.resolve(process.env.CANOE_EXE || path.join(__dirname, '../dist/CanoeDrop.exe'));
const BIG = Math.ceil(Number(process.argv[2] || 1024) / 16) * 16 * 1024 * 1024;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'canoe-drop-test-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const kids = [];

async function start(name, port, ui) {
  const dl = path.join(root, name + '-downloads');
  const p = spawn(EXE, ['--headless', '--no-discovery', '--bind', '127.0.0.1', '--port', port, '--ui-port', ui, '--key', 'k', '--data', path.join(root, name), '--downloads', dl]);
  kids.push(p);
  const app = { dl, port, log: '' };
  p.stderr.on('data', (d) => { app.log += d; });
  await new Promise((ok, no) => {
    p.stdout.on('data', (d) => { app.log += d; const m = /READY (\S+)\/#/.exec(app.log); if (m) { app.url = m[1]; ok(); } });
    p.on('exit', () => no(new Error(name + ' quit: ' + app.log)));
    setTimeout(() => no(new Error('no start: ' + app.log)), 15000);
  });
  app.api = async (op, body) => {
    const r = await fetch(app.url + '/api/' + op, { method: body === undefined ? 'GET' : 'POST', headers: { 'X-Key': 'k' }, body: body === undefined || body instanceof Blob ? body : JSON.stringify(body) });
    assert.equal(r.status, 200);
    return r.json();
  };
  app.find = async (tid) => (await app.api('state')).transfers.find((t) => t.tid === tid);
  app.until = async (tid, test, ms = 60000) => {
    for (const end = Date.now() + ms; ;) {
      const t = await app.find(tid);
      if (t && test(t)) return t;
      if (Date.now() > end) throw new Error('timeout: ' + JSON.stringify(t) + '\n' + app.log.slice(-2000));
      await wait(50);
    }
  };
  return app;
}

function walk(dir, base = '') {
  const files = [], dirs = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base + e.name, full = path.join(dir, e.name);
    if (e.isDirectory()) { dirs.push(rel); const s = walk(full, rel + '/'); files.push(...s.files); dirs.push(...s.dirs); }
    else { const st = fs.statSync(full); files.push({ path: rel, full, size: st.size, mtime: Math.floor(st.mtimeMs) }); }
  }
  return { files, dirs };
}
async function hash(f) { const h = crypto.createHash('sha256'); for await (const c of fs.createReadStream(f, { highWaterMark: 1 << 20 })) h.update(c); return h.digest('hex'); }

// Does what the window does: reads the files and hands them over on four lanes.
async function send(from, peer, tree, accept) {
  const { tid } = await from.api('send', { peer, dirs: tree.dirs, files: tree.files.map((f) => [f.path, f.size, f.mtime]) });
  if (accept) await accept(tid);
  const s = await from.until(tid, (t) => t.state !== 'asking');
  const finished = s.state !== 'sending' ? Promise.resolve() : Promise.all([0, 1, 2, 3].map(async (lane) => {
    const open = new Map();
    let c = await from.api('next?tid=' + tid);
    while (c.status === 'ok') {
      const parts = [];
      for (const [i, off, len] of c.segs) {
        const f = tree.files[i];
        if (!open.has(i)) { if (open.size > 50) { for (const h of open.values()) await h.close(); open.clear(); } open.set(i, await fs.promises.open(f.full)); }
        const b = Buffer.allocUnsafe(len);
        await open.get(i).read(b, 0, len, off);
        parts.push(b);
      }
      const body = new Blob(parts);
      let r;
      do { r = await from.api(`push?tid=${tid}&n=${c.n}&lane=${lane}`, body); if (r.status === 'retry') from.retries = (from.retries || 0) + 1; } while (r.status === 'retry');
      c = r;
    }
    for (const h of open.values()) await h.close();
  }));
  return { tid, finished };
}
const over = (t) => ['done', 'failed', 'declined', 'cancelled'].includes(t.state);

async function same(srcTree, dstDir) {
  const got = walk(dstDir);
  assert.deepEqual(got.files.map((f) => f.path).sort(), srcTree.files.map((f) => f.path).sort());
  assert.deepEqual(got.dirs.sort(), [...srcTree.dirs].sort());
  const by = new Map(got.files.map((f) => [f.path, f]));
  for (const f of srcTree.files) {
    const g = by.get(f.path);
    assert.equal(g.size, f.size); assert.equal(g.mtime, f.mtime, 'date of ' + f.path);
    assert.equal(await hash(g.full), await hash(f.full), f.path);
  }
}

// Sits between the two apps so connections can be cut.
function proxy(port, to) {
  const socks = new Set(); let refuse = false;
  net.createServer((a) => {
    if (refuse) { a.destroy(); return; }
    const b = net.connect(to, '127.0.0.1');
    for (const s of [a, b]) { socks.add(s); s.on('error', () => {}); s.on('close', () => { socks.delete(s); a.destroy(); b.destroy(); }); }
    a.pipe(b); b.pipe(a);
  }).listen(port, '127.0.0.1').unref();
  return { cut(ms) { refuse = true; for (const s of socks) s.destroy(); setTimeout(() => { refuse = false; }, ms); return socks.size; } };
}

function stranger(port) {
  const key = path.join(root, 'x.key'), crt = path.join(root, 'x.crt');
  if (!fs.existsSync(key)) execFileSync('C:/Program Files/Git/usr/bin/openssl.exe', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '2', '-subj', '/CN=x'], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  return new Promise((ok, no) => {
    const s = tls.connect({ host: '127.0.0.1', port, key: fs.readFileSync(key), cert: fs.readFileSync(crt), rejectUnauthorized: false }, () => {
      let buf = Buffer.alloc(0), closed = false; const waiting = [];
      const pump = () => { while (waiting.length) { if (buf.length >= 4 && buf.length >= 4 + buf.readInt32LE(0)) { const n = buf.readInt32LE(0); const m = JSON.parse(buf.subarray(4, 4 + n)); buf = buf.subarray(4 + n); waiting.shift()(m); } else if (closed) waiting.shift()(null); else return; } };
      s.on('data', (d) => { buf = Buffer.concat([buf, d]); pump(); }); s.on('close', () => { closed = true; pump(); });
      ok({ s, send(o) { const b = Buffer.from(JSON.stringify(o)), h = Buffer.alloc(4); h.writeInt32LE(b.length); s.write(Buffer.concat([h, b])); }, read: () => new Promise((r) => { waiting.push(r); pump(); }) });
    });
    s.on('error', no);
  });
}

async function main() {
  const ok = (s) => console.log('ok   ' + s);
  const a = await start('a', 48201, 47901), b = await start('b', 48202, 47921);
  assert.equal((await fetch(a.url + '/api/state')).status, 403); ok('the page API refuses callers without the key');

  assert.match((await a.api('connect', { address: 'nonsense' })).error, /Enter an address/);
  assert.match((await a.api('connect', { address: '127.0.0.1:1' })).error, /Nothing answered/);
  assert.match((await a.api('connect', { address: '127.0.0.1:48201' })).error, /this PC/);
  const peerB = (await a.api('connect', { address: '127.0.0.1:48202' })).id;
  assert.equal((await b.api('state')).peers.length, 1); ok('connecting one way lists each PC on the other');

  // A tree with the awkward things in it.
  const src = path.join(root, 'src'), top = path.join(src, 'Projekt ünï 日本');
  fs.mkdirSync(path.join(top, 'empty folder'), { recursive: true });
  const deep = path.join(top, ...Array(12).fill('a rather long folder name for this'));
  fs.mkdirSync('\\\\?\\' + deep, { recursive: true });
  fs.writeFileSync('\\\\?\\' + path.join(deep, 'deep.txt'), 'deep');
  fs.writeFileSync(path.join(top, 'nothing.txt'), '');
  fs.writeFileSync(path.join(top, '.hidden name with (1).tar.gz'), crypto.randomBytes(12345));
  fs.mkdirSync(path.join(top, 'small'));
  for (let i = 0; i < 5000; i++) fs.writeFileSync(path.join(top, 'small', i + '.bin'), crypto.randomBytes(i % 3000));
  fs.writeFileSync(path.join(top, 'medium.bin'), crypto.randomBytes(20 * 1024 * 1024 + 7));
  fs.mkdirSync(path.join(top, 'split'));   // 300 KB files, so some straddle two chunks
  for (let i = 0; i < 60; i++) { const p = path.join(top, 'split', i + '.bin'); fs.writeFileSync(p, crypto.randomBytes(300000)); fs.utimesSync(p, 1.6e9 + i, 1.6e9 + i); }
  fs.utimesSync(path.join(top, 'medium.bin'), new Date('2019-05-04T03:02:01Z'), new Date('2019-05-04T03:02:01Z'));
  const tree = walk('\\\\?\\' + src);
  let codeA, codeB, confirms = 0;
  const accept = (always) => async (tid) => {
    const t = await b.until(tid, (x) => x.state === 'asking'); codeB = t.code; codeA = (await a.until(tid, (x) => x.code)).code;
    await b.api('answer', { tid, yes: true, always });
    if ((await a.find(tid)).confirm) {
      await b.until(tid, (x) => x.state === 'starting'); await wait(500);
      assert.equal((await a.find(tid)).state, 'asking', 'nothing may be sent before the code is confirmed here');
      await a.api('confirm', { tid }); confirms++;
    }
  };
  let r = await send(a, peerB, tree, accept(false)); await r.finished;
  let t = await a.until(r.tid, over); assert.equal(t.state, 'done', JSON.stringify(t));
  assert.equal(codeA, codeB); assert.match(codeA, /^\d{3} \d{3}$/); assert.equal(confirms, 1); ok('both PCs show the same code, and the first send waits until it is confirmed');
  const code1 = codeA;
  await same(tree, '\\\\?\\' + b.dl); ok(`5,000+ files, odd names, long paths, empty ones and dates arrive intact (${t.ms} ms)`);

  r = await send(a, peerB, tree, accept(true)); await r.finished; t = await a.until(r.tid, (x) => x.state === 'done');
  assert.equal(confirms, 1, 'asks only once'); assert.notEqual(codeA, code1, 'the code is new each time');
  assert.deepEqual(fs.readdirSync(b.dl).sort(), ['Projekt ünï 日本', 'Projekt ünï 日本 (2)'].sort()); ok(`sending twice keeps both copies (${t.ms} ms now that the source files are warm)`);

  const bigDir = path.join(root, 'big'); fs.mkdirSync(bigDir);
  const big = path.join(bigDir, 'big.bin'), fd = fs.openSync(big, 'w'), block = crypto.randomBytes(16 * 1024 * 1024);
  for (let n = 0; n < BIG; n += block.length) { block.writeDoubleLE(n, 0); fs.writeSync(fd, block); }
  fs.closeSync(fd);
  const bigTree = walk(bigDir);
  r = await send(a, peerB, bigTree); await r.finished; t = await a.until(r.tid, over);
  assert.equal(t.state, 'done', JSON.stringify(t));
  assert.equal(await hash(path.join(b.dl, 'big.bin')), await hash(big));
  ok(`trusted PC needs no answer; ${(BIG / 1e6).toFixed(0)} MB in ${t.ms} ms = ${(BIG / 1e3 / t.ms).toFixed(0)} MB/s (${(BIG * 8 / 1e6 / t.ms).toFixed(1)} Gbps) on loopback`);
  fs.unlinkSync(path.join(b.dl, 'big.bin'));

  // Stop from either side.
  for (const [who, name] of [[a, 'sender'], [b, 'receiver']]) {
    r = await send(a, peerB, bigTree); await a.until(r.tid, (x) => x.moved > 50e6);
    await who.api('cancel', { tid: r.tid }); await r.finished;
    assert.equal((await a.until(r.tid, over)).state, 'cancelled'); assert.equal((await b.until(r.tid, over)).state, 'cancelled');
    await wait(500); assert(!fs.existsSync(path.join(b.dl, 'big.bin')) && !fs.existsSync(path.join(b.dl, '.incoming')));
    ok('stopping from the ' + name + ' leaves nothing behind');
  }

  // Wi-Fi that drops out twice in the middle.
  const px = proxy(48203, 48202);
  const c = await start('c', 48204, 47941);   // knows no other way to reach b
  assert.equal((await c.api('connect', { address: '127.0.0.1:48203' })).id, peerB);
  r = await send(c, peerB, bigTree, async (tid) => { await b.until(tid, (x) => x.state === 'asking'); await b.api('answer', { tid, yes: true, always: false }); await c.api('confirm', { tid }); });
  for (const mark of [0.2, 0.6]) { await c.until(r.tid, (x) => x.moved > BIG * mark); assert(px.cut(2000) > 0); }
  await r.finished; t = await c.until(r.tid, over); assert.equal(t.state, 'done', JSON.stringify(t)); assert.equal(t.moved, BIG);
  assert(c.retries > 0);
  assert.equal(await hash(path.join(b.dl, 'big.bin')), await hash(big)); ok(`two connection drops: carried on (${c.retries} chunks resent) and the file is intact`);

  // A stranger on the network.
  const offer = async (x, o) => {
    const nonce = crypto.randomBytes(32).toString('hex'), sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
    x.send({ op: 'offer2', name: 'x', title: 'hi', port: 0, commit: o.cheat ? sha('something else') : sha(nonce), ...o });
    assert.equal((await x.read()).ok, true); x.send({ nonce });
  };
  const manifest = async (files, bytes, dirs = []) => {
    const x = await stranger(48202), tid = crypto.randomBytes(16).toString('hex');
    await offer(x, { tid, count: files.length, bytes });
    await b.until(tid, (q) => q.state === 'asking'); await b.api('answer', { tid, yes: true, always: false });
    assert.equal((await x.read()).ok, true); x.send({ dirs, files }); return { tid, reply: await x.read(), x };
  };
  const before = fs.readdirSync(b.dl).sort();
  for (const bad of ['../evil.txt', '..\\evil.txt', 'C:/evil.txt', '/evil.txt', 'a/../../evil.txt', 'x:stream', 'con.txt', 'a//b', 'dot.', ''])
    assert.equal((await manifest([[bad, 4, 0]], 4)).reply.ok, false, bad);
  assert.equal((await manifest([['ok.txt', 4, 0]], 4, ['../evil'])).reply.ok, false);
  assert.equal((await manifest([['ok.txt', 4000, 0]], 4)).reply.ok, false);
  assert.equal((await manifest([['a.txt', 2, 0], ['A.txt', 2, 0]], 4)).reply.ok, false);
  ok('paths that climb out, reserved names, duplicates and wrong totals are refused');
  const m = await manifest([['ok.txt', 4, 0]], 4); assert.equal(m.reply.ok, true);
  let x = await stranger(48202); x.send({ op: 'data', tid: m.tid }); assert.equal((await x.read()).ok, true);
  const f = Buffer.alloc(20 + 8); f.writeInt32LE(1, 0); f.writeInt32LE(0, 4); f.writeBigInt64LE(2n, 8); f.writeInt32LE(8, 16); x.s.write(f);
  assert.equal(await x.read(), null);
  x = await stranger(48202); x.send({ op: 'done', tid: m.tid }); assert.equal((await x.read()).ok, false);
  x = await stranger(48202); x.send({ op: 'data', tid: r.tid }); assert.equal((await x.read()).ok, false);
  x = await stranger(48202); x.send({ op: 'cancel', tid: m.tid }); await x.read();
  ok('writing past the end of a file, finishing early and joining someone else’s transfer are refused');

  x = await stranger(48202); const dt = crypto.randomBytes(16).toString('hex');
  await offer(x, { tid: dt, count: 1, bytes: 4 });
  await b.until(dt, (q) => q.state === 'asking'); await b.api('answer', { tid: dt, yes: false, always: false });
  assert.equal((await x.read()).declined, true); ok('declining works');
  x = await stranger(48202); const huge = crypto.randomBytes(16).toString('hex'); await offer(x, { tid: huge, count: 1, bytes: 1e15 });
  assert.match((await x.read()).error, /free space/); assert.equal(await b.find(huge), undefined); ok('files that do not fit are refused up front');
  x = await stranger(48202); const ct = crypto.randomBytes(16).toString('hex'); await offer(x, { tid: ct, count: 1, bytes: 4, cheat: true });
  assert.equal(await x.read(), null); assert.equal(await b.find(ct), undefined); ok('a sender that changes its number after seeing ours is dropped');
  x = await stranger(48202); x.send({ op: 'offer', name: 'x', tid: ct, title: 'hi', count: 1, bytes: 4, port: 0 });
  assert.match((await x.read()).error, /Update/); ok('the old version is told to update');

  // Starting over until the codes match.
  const vain = async () => { const q = await stranger(48202); q.send({ op: 'offer2', name: 'x', tid: crypto.randomBytes(16).toString('hex'), title: 'hi', count: 1, bytes: 4, port: 0, commit: 'a'.repeat(64) }); const z = await q.read(); q.s.destroy(); return z; };
  const refused = async () => { const q = await stranger(48202), tid = crypto.randomBytes(16).toString('hex'); await offer(q, { tid, count: 1, bytes: 4 }); await b.until(tid, (z) => z.state === 'asking'); await b.api('answer', { tid, yes: false, always: false }); assert.equal((await q.read()).declined, true); };
  await refused(); for (let i = 0; i < 4; i++) assert.equal((await vain()).ok, true);
  await refused(); ok('an answer from a person starts the count again');
  // One that shows its question and hangs up at once counts as well.
  x = await stranger(48202); const ht = crypto.randomBytes(16).toString('hex'); await offer(x, { tid: ht, count: 1, bytes: 4 }); await b.until(ht, (q) => q.state === 'asking'); x.s.destroy(); await b.until(ht, over);
  for (let i = 0; i < 4; i++) assert.equal((await vain()).ok, true);
  for (let i = 0; i < 5; i++) { const z = await vain(); assert.equal(z.ok, false); assert.equal(z.nonce, undefined); assert.match(z.error, /Too many tries/); } ok('starting over until the codes match is cut off after five tries');
  await wait(300); assert.deepEqual(fs.readdirSync(b.dl).sort(), before); assert(!fs.existsSync(path.join(root, 'evil.txt')));
  const tiny = path.join(root, 'tiny'); fs.mkdirSync(tiny); fs.writeFileSync(path.join(tiny, 'tiny.txt'), 'tiny');
  r = await send(a, peerB, walk(tiny)); await r.finished; assert.equal((await a.until(r.tid, over)).state, 'done'); assert.equal(fs.readFileSync(path.join(b.dl, 'tiny.txt'), 'utf8'), 'tiny'); ok('and a trusted PC can still send meanwhile');
}

main().then(() => { console.log('all passed'); return 0; }, (e) => { console.error('FAILED', e); return 1; }).then(async (code) => {
  for (const k of kids) k.kill();
  await wait(500);
  try { fs.rmSync('\\\\?\\' + root, { recursive: true, force: true }); } catch (e) { console.log('left behind: ' + root); }
  process.exit(code);
});
