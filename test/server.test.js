'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createServer, parseRange, resolveSafePath, decideDirect,
  cacheKey, srtToVtt, encodeFileId, decodeFileId,
} = require('../server.js');

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'csv-test-')); }

async function withServer(options, fn) {
  const { server } = createServer(options);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { return await fn(base); } finally { server.close(); }
}

test('parseRange: full, open, suffix, unsatisfiable, invalid', () => {
  assert.equal(parseRange(null, 100), null);
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange('bytes=0-999', 100), { start: 0, end: 99 });
  assert.equal(parseRange('bytes=100-', 100).unsatisfiable, true);
  assert.equal(parseRange('bytes=50-40', 100).unsatisfiable, true);
  assert.equal(parseRange('bytes=-0', 100).invalid, true);
  assert.equal(parseRange('nonsense', 100).invalid, true);
});

test('resolveSafePath rejects traversal and symlink escape', () => {
  const root = tmpdir();
  const outside = tmpdir();
  fs.writeFileSync(path.join(root, 'a.mp4'), 'x');
  fs.writeFileSync(path.join(outside, 'secret.mp4'), 'y');
  fs.symlinkSync(path.join(outside, 'secret.mp4'), path.join(root, 'link.mp4'));
  assert.ok(resolveSafePath(root, 'a.mp4'));
  assert.equal(resolveSafePath(root, '../secret.mp4'), null);
  assert.equal(resolveSafePath(root, 'link.mp4'), null);
  assert.equal(resolveSafePath(root, 'missing.mp4'), null);
  assert.equal(resolveSafePath(root, ''), null);
});

test('decideDirect: codec/container matrix', () => {
  assert.equal(decideDirect({ videoCodec: 'h264', audioCodec: 'aac' }, '.mp4'), true);
  assert.equal(decideDirect({ videoCodec: 'h264', audioCodec: null }, '.mov'), true);
  assert.equal(decideDirect({ videoCodec: 'hevc', audioCodec: 'aac' }, '.mp4'), false);
  assert.equal(decideDirect({ videoCodec: 'vp9', audioCodec: 'opus' }, '.webm'), true);
  assert.equal(decideDirect({ videoCodec: 'av1', audioCodec: 'opus' }, '.webm'), false);
  assert.equal(decideDirect({ videoCodec: 'h264', audioCodec: 'aac' }, '.mkv'), false);
  assert.equal(decideDirect({ videoCodec: 'mpeg4', audioCodec: 'mp3' }, '.avi'), false);
  assert.equal(decideDirect(null, '.mp4'), true); // no ffprobe fallback
  assert.equal(decideDirect(null, '.mkv'), false);
});

test('cacheKey is stable and sensitive to mtime/size', () => {
  const k1 = cacheKey('/home/u/Videos/a.webm', 1000, 500);
  assert.equal(k1, cacheKey('/home/u/Videos/a.webm', 1000, 500));
  assert.notEqual(k1, cacheKey('/home/u/Videos/a.webm', 2000, 500));
  assert.notEqual(k1, cacheKey('/home/u/Videos/a.webm', 1000, 501));
  assert.notEqual(k1, cacheKey('/home/u/Videos/b.webm', 1000, 500));
});

test('srtToVtt converts timestamps', () => {
  const vtt = srtToVtt('1\n00:00:01,000 --> 00:00:02,500\nשלום\n');
  assert.ok(vtt.startsWith('WEBVTT'));
  assert.ok(vtt.includes('00:00:01.000 --> 00:00:02.500'));
});

test('file id round-trips label and relative path', () => {
  const id = encodeFileId('clouddrive', 'sub dir/סרט.mp4');
  assert.deepEqual(decodeFileId(id), { label: 'clouddrive', rel: 'sub dir/סרט.mp4' });
  assert.equal(decodeFileId('!!!'), null);
});

test('auth on by default: 401, token cookie flow, health exempt', async () => {
  const root = tmpdir();
  await withServer({ roots: [{ label: 'home', dir: root }], token: 'sekret' }, async (base) => {
    assert.equal((await fetch(base + '/api/files')).status, 401);
    assert.equal((await fetch(base + '/api/health')).status, 200);
    const login = await fetch(base + '/?token=sekret', { redirect: 'manual' });
    assert.equal(login.status, 302);
    const cookie = login.headers.get('set-cookie');
    assert.ok(cookie.includes('csv_token=sekret'));
    const ok = await fetch(base + '/api/files', { headers: { cookie } });
    assert.equal(ok.status, 200);
    assert.equal((await fetch(base + '/?token=wrong', { redirect: 'manual' })).status, 401);
  });
});

test('listing across two roots with source labels + range + subtitles', async () => {
  const home = tmpdir(), cloud = tmpdir();
  const data = Buffer.alloc(10000, 7);
  fs.writeFileSync(path.join(home, 'home-movie.mp4'), data);
  fs.mkdirSync(path.join(cloud, 'sub'));
  fs.writeFileSync(path.join(cloud, 'sub', 'cloud-movie.mp4'), data);
  fs.writeFileSync(path.join(cloud, 'sub', 'cloud-movie.srt'),
    '1\n00:00:01,000 --> 00:00:02,000\nהיי\n');
  fs.writeFileSync(path.join(home, 'notes.txt'), 'not a video');
  const roots = [
    { label: 'clouddrive', dir: cloud },
    { label: 'home', dir: home },
  ];
  await withServer({ roots, requireToken: false, ffprobe: '/nonexistent/ffprobe' }, async (base) => {
    const { files } = await (await fetch(base + '/api/files')).json();
    assert.equal(files.length, 2);
    const bySource = Object.fromEntries(files.map((f) => [f.source, f]));
    assert.equal(bySource.home.name, 'home-movie.mp4');
    assert.equal(bySource.clouddrive.name, 'cloud-movie.mp4');
    assert.equal(bySource.clouddrive.hasSubtitles, true);
    assert.equal(bySource.clouddrive.subtitleFormat, 'srt');

    const id = encodeURIComponent(bySource.home.file);
    const ranged = await fetch(`${base}/video/${id}`, { headers: { range: 'bytes=100-199' } });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get('content-range'), 'bytes 100-199/10000');
    assert.equal((await ranged.arrayBuffer()).byteLength, 100);
    const bad = await fetch(`${base}/video/${id}`, { headers: { range: 'bytes=99999-' } });
    assert.equal(bad.status, 416);
    const head = await fetch(`${base}/video/${id}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '10000');

    const subs = await (await fetch(`${base}/subtitles/${encodeURIComponent(bySource.clouddrive.file)}`)).text();
    assert.ok(subs.startsWith('WEBVTT'));
    assert.ok(subs.includes('00:00:01.000'));

    // Subtitle picker: list subtitle files from the folders and fetch
    // one directly by its own id (for a movie with a different name).
    const { subtitles } = await (await fetch(base + '/api/subtitles')).json();
    assert.equal(subtitles.length, 1);
    assert.equal(subtitles[0].name, 'cloud-movie.srt');
    assert.equal(subtitles[0].source, 'clouddrive');
    const picked = await (await fetch(`${base}/subtitles/${encodeURIComponent(subtitles[0].file)}`)).text();
    assert.ok(picked.startsWith('WEBVTT'));
    assert.ok(picked.includes('היי'));
    const forgedSub = encodeFileId('home', '../secret.srt');
    assert.equal((await fetch(`${base}/subtitles/${encodeURIComponent(forgedSub)}`)).status, 404);

    // Traversal via forged file id must 404.
    const forged = encodeFileId('home', '../secret.mp4');
    assert.equal((await fetch(`${base}/video/${encodeURIComponent(forged)}`)).status, 404);
    // Not transcoded yet.
    assert.equal((await fetch(`${base}/cached/${id}`)).status, 404);
    const status = await (await fetch(`${base}/api/transcode/status?file=${id}`)).json();
    assert.equal(status.state, 'none');
  });
});

test('progressive: cached file served with range, bad id 404', async () => {
  const home = tmpdir(), cacheDir = tmpdir();
  const moviePath = path.join(home, 'movie.avi');
  fs.writeFileSync(moviePath, Buffer.alloc(5000, 3));
  const stat = fs.statSync(moviePath);
  const cachedData = Buffer.alloc(8000, 9);
  fs.writeFileSync(path.join(cacheDir, cacheKey(moviePath, stat.mtimeMs, stat.size) + '.mp4'), cachedData);
  await withServer(
    { roots: [{ label: 'home', dir: home }], requireToken: false, cacheDir, ffprobe: '/nonexistent/ffprobe' },
    async (base) => {
      const { files } = await (await fetch(base + '/api/files')).json();
      assert.equal(files.length, 1);
      assert.equal(files[0].cached, true);
      const id = encodeURIComponent(files[0].file);
      const full = await fetch(`${base}/progressive/${id}`);
      assert.equal(full.status, 200);
      assert.equal(full.headers.get('content-type'), 'video/mp4');
      assert.equal((await full.arrayBuffer()).byteLength, 8000);
      const ranged = await fetch(`${base}/progressive/${id}`, { headers: { range: 'bytes=100-199' } });
      assert.equal(ranged.status, 206);
      assert.equal(ranged.headers.get('content-range'), 'bytes 100-199/8000');
      assert.equal((await ranged.arrayBuffer()).byteLength, 100);
      const forged = encodeFileId('home', '../secret.avi');
      assert.equal((await fetch(`${base}/progressive/${encodeURIComponent(forged)}`)).status, 404);
    });
});
