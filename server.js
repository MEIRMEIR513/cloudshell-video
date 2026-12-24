#!/usr/bin/env node
// CloudShell Video: play video files stored in Azure Cloud Shell in your
// browser, through Web Preview. Browser-compatible files are served
// directly with HTTP Range (seeking works). Other files (e.g. AV1/Opus
// WebM, MKV, AVI) are transcoded ONCE to a cached H.264/AAC MP4 on disk
// with a progress bar, then played from cache with full seeking — no
// fragile realtime transcoding stream.
// Node 18+, zero dependencies. FFmpeg/ffprobe needed only for probing
// and transcoding; see install-ffmpeg.sh (no sudo).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const PORT = +process.env.PORT || 8099; // 8080 is NOT allowed by Web Preview
const HOST = process.env.HOST || '0.0.0.0'; // Web Preview proxy needs this
const HOME = process.env.HOME || require('os').homedir();
const COOKIE_NAME = 'csv_token';
const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.ogv', '.mkv', '.avi', '.wmv', '.flv', '.ts', '.m2ts', '.mpg', '.mpeg']);
const SUB_EXTS = new Set(['.srt', '.vtt']);
const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/x-m4v', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.ogv': 'video/ogg', '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo', '.wmv': 'video/x-ms-wmv', '.flv': 'video/x-flv',
  '.ts': 'video/MP2T', '.m2ts': 'video/MP2T', '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg',
};

// ---------- video roots ----------
// Cloud Shell persistence: only $HOME (5GB image) and ~/clouddrive
// (Azure Files share) survive. Scan both by default.
function defaultRoots(home = HOME, env = process.env) {
  if (env.VIDEO_DIR) return [{ label: 'custom', dir: path.resolve(env.VIDEO_DIR) }];
  const roots = [];
  const cloudDrive = path.join(home, 'clouddrive');
  if (fs.existsSync(cloudDrive)) roots.push({ label: 'clouddrive', dir: path.join(cloudDrive, 'Videos') });
  roots.push({ label: 'home', dir: path.join(home, 'Videos') });
  return roots;
}

// ---------- pure helpers (exported for tests) ----------
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return { invalid: true };
  let start, end;
  if (m[1] === '') { // suffix range: last N bytes
    const suffix = +m[2];
    if (suffix === 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = +m[1];
    end = m[2] === '' ? size - 1 : Math.min(+m[2], size - 1);
  }
  if (start >= size || start > end) return { unsatisfiable: true };
  return { start, end };
}

function resolveSafePath(rootDir, relPath) {
  if (!relPath || typeof relPath !== 'string') return null;
  let rootReal;
  try { rootReal = fs.realpathSync(rootDir); } catch { return null; }
  const abs = path.resolve(rootReal, '.' + path.sep + relPath);
  if (abs !== rootReal && !abs.startsWith(rootReal + path.sep)) return null;
  let real;
  try { real = fs.realpathSync(abs); } catch { return null; }
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) return null;
  return real;
}

// Decide direct-play vs transcode from ffprobe data (pure).
// probe: {videoCodec, audioCodec} or null when ffprobe is unavailable.
function decideDirect(probe, ext) {
  ext = String(ext || '').toLowerCase();
  if (!probe || !probe.videoCodec) {
    // No probe: trust the container for the usual browser formats.
    return ['.mp4', '.m4v', '.mov', '.webm', '.ogv'].includes(ext);
  }
  const v = probe.videoCodec, a = probe.audioCodec || null;
  if (['.mp4', '.m4v', '.mov'].includes(ext)) {
    return v === 'h264' && (a === null || a === 'aac' || a === 'mp3');
  }
  if (ext === '.webm') {
    return (v === 'vp8' || v === 'vp9') && (a === null || a === 'opus' || a === 'vorbis');
  }
  if (ext === '.ogv') {
    return v === 'theora' && (a === null || a === 'vorbis' || a === 'opus');
  }
  return false;
}

function cacheKey(absPath, mtimeMs, size) {
  return crypto.createHash('sha256')
    .update(`${absPath}\n${Math.round(mtimeMs)}\n${size}`)
    .digest('hex').slice(0, 32);
}

function srtToVtt(srt) {
  const body = String(srt).replace(/\r\n?/g, '\n')
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return 'WEBVTT\n\n' + body.trim() + '\n';
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || '')), bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// File id: base64url of "<rootLabel>\n<relative path>".
function encodeFileId(label, rel) {
  return Buffer.from(`${label}\n${rel}`, 'utf8').toString('base64url');
}
function decodeFileId(id) {
  try {
    const s = Buffer.from(String(id), 'base64url').toString('utf8');
    const i = s.indexOf('\n');
    if (i <= 0) return null;
    return { label: s.slice(0, i), rel: s.slice(i + 1) };
  } catch { return null; }
}

// ---------- ffmpeg/ffprobe discovery ----------
function findTool(name, envVar) {
  if (process.env[envVar]) return process.env[envVar];
  const local = path.join(HOME, '.local', 'bin', name);
  if (fs.existsSync(local)) return local;
  return name; // rely on PATH; spawn errors are handled by callers
}

const probeCache = new Map();
function probeFile(ffprobe, absPath, stat) {
  const key = `${absPath}|${Math.round(stat.mtimeMs)}|${stat.size}`;
  if (probeCache.has(key)) return Promise.resolve(probeCache.get(key));
  return new Promise((resolve) => {
    execFile(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', absPath],
      { timeout: 20000 }, (err, stdout) => {
        let probe = null;
        if (!err) {
          try {
            const data = JSON.parse(stdout);
            const streams = data.streams || [];
            const v = streams.find((s) => s.codec_type === 'video');
            const a = streams.find((s) => s.codec_type === 'audio');
            probe = {
              videoCodec: v ? v.codec_name : null,
              audioCodec: a ? a.codec_name : null,
              width: v ? v.width : null,
              height: v ? v.height : null,
              duration: data.format && data.format.duration ? +data.format.duration : null,
            };
          } catch { probe = null; }
        }
        probeCache.set(key, probe);
        resolve(probe);
      });
  });
}

// ---------- server ----------
function createServer(options = {}) {
  const roots = options.roots || defaultRoots();
  const token = options.token || process.env.TOKEN || crypto.randomBytes(16).toString('hex');
  const requireToken = options.requireToken !== undefined
    ? options.requireToken
    : process.env.REQUIRE_TOKEN !== '0';
  const cacheDir = options.cacheDir || process.env.CACHE_DIR ||
    path.join(HOME, '.cache', 'cloudshell-video');
  const ffmpeg = options.ffmpeg || findTool('ffmpeg', 'FFMPEG_PATH');
  const ffprobe = options.ffprobe || findTool('ffprobe', 'FFPROBE_PATH');

  // ----- listing -----
  function walk(dir, base, out) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs, base, out);
      else if (e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase())) {
        out.push({ abs, rel: path.relative(base, abs) });
      }
    }
  }

  function subtitleFor(abs) {
    const base = abs.slice(0, abs.length - path.extname(abs).length);
    for (const ext of ['.vtt', '.srt']) {
      if (fs.existsSync(base + ext)) return { path: base + ext, format: ext.slice(1) };
    }
    return null;
  }

  function cachePathFor(abs, stat) {
    return path.join(cacheDir, cacheKey(abs, stat.mtimeMs, stat.size) + '.mp4');
  }

  async function listFiles() {
    const files = [];
    for (const root of roots) {
      const found = [];
      walk(root.dir, root.dir, found);
      for (const { abs, rel } of found) {
        let stat;
        try { stat = fs.statSync(abs); } catch { continue; }
        const ext = path.extname(abs).toLowerCase();
        const probe = await probeFile(ffprobe, abs, stat);
        const direct = decideDirect(probe, ext);
        const sub = subtitleFor(abs);
        const cached = !direct && fs.existsSync(cachePathFor(abs, stat));
        files.push({
          file: encodeFileId(root.label, rel),
          name: path.basename(abs),
          path: rel,
          source: root.label,
          size: stat.size,
          mtime: stat.mtimeMs,
          ext: ext.slice(1),
          direct,
          needsTranscode: !direct,
          cached,
          videoCodec: probe ? probe.videoCodec : null,
          audioCodec: probe ? probe.audioCodec : null,
          width: probe ? probe.width : null,
          height: probe ? probe.height : null,
          duration: probe ? probe.duration : null,
          hasSubtitles: !!sub,
          subtitleFormat: sub ? sub.format : null,
        });
      }
    }
    files.sort((a, b) => a.name.localeCompare(b.name, 'he'));
    return files;
  }

  function resolveFileId(id) {
    const decoded = decodeFileId(id);
    if (!decoded) return null;
    const root = roots.find((r) => r.label === decoded.label);
    if (!root) return null;
    const abs = resolveSafePath(root.dir, decoded.rel);
    if (!abs || !VIDEO_EXTS.has(path.extname(abs).toLowerCase())) return null;
    let stat;
    try { stat = fs.statSync(abs); } catch { return null; }
    if (!stat.isFile()) return null;
    return { root, rel: decoded.rel, abs, stat };
  }

  // Subtitle files anywhere in the video folders, so the user can pick
  // any .srt/.vtt from the folder for the current movie — not only a
  // sidecar with the same basename.
  function listSubtitles() {
    const out = [];
    for (const root of roots) {
      const found = [];
      (function walkSubs(dir, baseDir) {
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          const abs = path.join(dir, e.name);
          if (e.isDirectory()) walkSubs(abs, baseDir);
          else if (e.isFile() && SUB_EXTS.has(path.extname(e.name).toLowerCase())) {
            found.push({ abs, rel: path.relative(baseDir, abs) });
          }
        }
      })(root.dir, root.dir);
      for (const { abs, rel } of found) {
        let stat;
        try { stat = fs.statSync(abs); } catch { continue; }
        out.push({
          file: encodeFileId(root.label, rel),
          name: path.basename(abs),
          path: rel,
          source: root.label,
          size: stat.size,
          format: path.extname(abs).slice(1).toLowerCase(),
        });
      }
    }
    out.sort((a, b) => a.name.localeCompare(b.name, 'he'));
    return out;
  }

  function resolveSubtitleId(id) {
    const decoded = decodeFileId(id);
    if (!decoded) return null;
    const root = roots.find((r) => r.label === decoded.label);
    if (!root) return null;
    const abs = resolveSafePath(root.dir, decoded.rel);
    if (!abs || !SUB_EXTS.has(path.extname(abs).toLowerCase())) return null;
    let stat;
    try { stat = fs.statSync(abs); } catch { return null; }
    if (!stat.isFile()) return null;
    return { root, rel: decoded.rel, abs, stat, format: path.extname(abs).slice(1).toLowerCase() };
  }

  // ----- transcode manager: one at a time, cached MP4 on disk -----
  const jobs = new Map(); // cacheKey -> job
  const queue = [];
  let running = null;

  function jobStatus(job) {
    return {
      state: job.state, // queued|running|done|error
      percent: job.state === 'done' ? 100 : Math.floor(job.percent || 0),
      error: job.error || null,
    };
  }

  function enqueueTranscode(resolved) {
    const key = cacheKey(resolved.abs, resolved.stat.mtimeMs, resolved.stat.size);
    const cachePath = cachePathFor(resolved.abs, resolved.stat);
    let job = jobs.get(key);
    if (fs.existsSync(cachePath)) {
      job = { key, state: 'done', percent: 100, cachePath, partPath: cachePath + '.part' };
      jobs.set(key, job);
      return job;
    }
    if (job && (job.state === 'queued' || job.state === 'running')) return job;
    job = { key, state: 'queued', percent: 0, cachePath, partPath: cachePath + '.part', resolved, error: null };
    jobs.set(key, job);
    queue.push(job);
    pumpQueue();
    return job;
  }

  function pumpQueue() {
    if (running || queue.length === 0) return;
    const job = queue.shift();
    running = job;
    runTranscode(job).finally(() => { running = null; pumpQueue(); });
  }

  async function runTranscode(job) {
    job.state = 'running';
    job.percent = 0;
    const { abs, stat } = job.resolved;
    const probe = await probeFile(ffprobe, abs, stat);
    const duration = probe && probe.duration ? probe.duration : null;
    fs.mkdirSync(cacheDir, { recursive: true });
    const partPath = job.cachePath + '.part';
    const args = [
      '-hide_banner', '-nostdin', '-y', '-i', abs,
      '-map', '0:v:0', '-map', '0:a:0?',
      '-vf', "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p",
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
      '-g', '48', '-keyint_min', '48', '-sc_threshold', '0',
      '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
      // Fragmented MP4: playable while still being written (moov up
      // front, then moof/mdat fragments ~2s each), and Range-seekable
      // once cached.
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-frag_duration', '2000000',
      '-progress', 'pipe:1', '-nostats',
      '-f', 'mp4', partPath,
    ];
    await new Promise((resolve) => {
      const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderrTail = '';
      let stdoutBuf = '';
      proc.stdout.on('data', (d) => {
        stdoutBuf += d.toString();
        const lines = stdoutBuf.split('\n');
        stdoutBuf = lines.pop();
        for (const line of lines) {
          const m = /^out_time_ms=(\d+)/.exec(line.trim());
          if (m && duration) {
            job.percent = Math.min(99, (+m[1] / 1e6 / duration) * 100);
          }
          if (line.trim() === 'progress=end') job.percent = 99;
        }
      });
      proc.stderr.on('data', (d) => { stderrTail = (stderrTail + d.toString()).slice(-2000); });
      proc.on('error', (e) => {
        job.state = 'error';
        job.error = e.code === 'ENOENT'
          ? 'FFmpeg לא מותקן. הרץ: bash install-ffmpeg.sh'
          : String(e.message || e);
        try { fs.unlinkSync(partPath); } catch {}
        resolve();
      });
      proc.on('close', (code) => {
        if (code === 0 && fs.existsSync(partPath)) {
          try {
            fs.renameSync(partPath, job.cachePath); // atomic publish
            job.state = 'done';
            job.percent = 100;
          } catch (e) {
            job.state = 'error';
            job.error = String(e.message || e);
          }
        } else if (job.state !== 'error') {
          job.state = 'error';
          job.error = (stderrTail.trim().split('\n').pop() || `ffmpeg exited ${code}`);
          try { fs.unlinkSync(partPath); } catch {}
        }
        resolve();
      });
    });
  }

  function transcodeStatus(resolved) {
    const key = cacheKey(resolved.abs, resolved.stat.mtimeMs, resolved.stat.size);
    const cachePath = cachePathFor(resolved.abs, resolved.stat);
    if (fs.existsSync(cachePath)) return { state: 'done', percent: 100, error: null };
    const job = jobs.get(key);
    if (!job) return { state: 'none', percent: 0, error: null };
    return jobStatus(job);
  }

  // ----- progressive playback while transcoding -----
  // Stream the growing .part file (fragmented MP4) tail-follow style:
  // send what exists, then new bytes as FFmpeg writes them, until the
  // job finishes (file renamed to cache) or errors. Client disconnect
  // stops only this response; the transcode job keeps running.
  async function serveProgressive(req, res, resolved) {
    const job = enqueueTranscode(resolved);
    if (job.state === 'done' && fs.existsSync(job.cachePath)) {
      return serveFileRange(req, res, job.cachePath, fs.statSync(job.cachePath), 'video/mp4');
    }
    // Range start offset (browsers may ask bytes=N- when resuming).
    let offset = 0;
    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const m = /^bytes=(\d+)-/.exec(String(rangeHeader).trim());
      if (m) offset = +m[1];
    }
    let closed = false;
    req.on('close', () => { closed = true; });
    res.on('close', () => { closed = true; });

    // Wait until there is enough data to start (or job ends). Generous
    // timeout: the job may be queued behind another transcode.
    const MIN_BYTES = 256 * 1024;
    const deadline = Date.now() + 10 * 60 * 1000;
    const partSize = () => { try { return fs.statSync(job.partPath).size; } catch { return 0; } };
    while (!closed && job.state !== 'done' && job.state !== 'error' &&
           partSize() < Math.max(MIN_BYTES, offset + 1) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
    if (closed) return;
    if (job.state === 'error') {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Transcode failed: ' + (job.error || 'unknown error'));
    }
    if (job.state === 'done' && fs.existsSync(job.cachePath)) {
      return serveFileRange(req, res, job.cachePath, fs.statSync(job.cachePath), 'video/mp4');
    }
    if (partSize() === 0) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Transcode has not produced data yet');
    }

    const headers = { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' };
    if (offset > 0) {
      // Total size unknown while converting: open-ended Content-Range.
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${offset}-/*`, 'Accept-Ranges': 'bytes' });
    } else {
      res.writeHead(200, headers);
    }
    if (req.method === 'HEAD') return res.end();

    let pos = offset;
    while (!closed) {
      // After completion the .part is renamed to the cache file; keep
      // following whichever path currently holds the data.
      const srcPath = fs.existsSync(job.partPath) ? job.partPath
        : (fs.existsSync(job.cachePath) ? job.cachePath : null);
      let size = 0;
      if (srcPath) { try { size = fs.statSync(srcPath).size; } catch { size = 0; } }
      if (srcPath && size > pos) {
        const chunk = await new Promise((resolve) => {
          const rs = fs.createReadStream(srcPath, { start: pos, end: size - 1 });
          const parts = [];
          rs.on('data', (d) => parts.push(d));
          rs.on('end', () => resolve(Buffer.concat(parts)));
          rs.on('error', () => resolve(Buffer.alloc(0)));
        });
        if (closed) return;
        if (chunk.length) {
          pos += chunk.length;
          if (!res.write(chunk)) {
            await new Promise((r) => {
              const done = () => { res.removeListener('drain', done); res.removeListener('close', done); r(); };
              res.once('drain', done); res.once('close', done);
            });
          }
          continue;
        }
      }
      if (job.state === 'done') {
        // One last drain pass happened above if data remained.
        if (!srcPath || size <= pos) break;
        continue;
      }
      if (job.state === 'error') break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!closed) res.end();
  }

  // ----- HTTP helpers -----
  function sendJson(res, code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  }

  function serveFileRange(req, res, abs, stat, contentType) {
    const range = parseRange(req.headers.range, stat.size);
    const headers = {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };
    if (range && (range.invalid || range.unsatisfiable)) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      return res.end();
    }
    if (!range) {
      res.writeHead(200, { ...headers, 'Content-Length': stat.size });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(abs).pipe(res);
    }
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
      'Content-Length': range.end - range.start + 1,
    });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(abs, { start: range.start, end: range.end }).pipe(res);
  }

  function readBody(req) {
    return new Promise((resolve) => {
      let body = '';
      req.on('data', (d) => { body += d; if (body.length > 1e6) req.destroy(); });
      req.on('end', () => {
        try { resolve(JSON.parse(body || '{}')); } catch { resolve({}); }
      });
      req.on('error', () => resolve({}));
    });
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    // Azure Web Preview may serve us under a /<port>/ path prefix.
    const p = u.pathname.replace(/^\/\d{4,5}(?=\/|$)/, '') || '/';

    if (p === '/api/health') return sendJson(res, 200, { ok: true });

    if (requireToken) {
      const qToken = u.searchParams.get('token');
      if (qToken !== null) {
        if (!timingSafeEqualStr(qToken, token)) {
          res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Unauthorized');
        }
        u.searchParams.delete('token');
        res.writeHead(302, {
          Location: u.pathname + (u.search || ''),
          'Set-Cookie': `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 30}`,
        });
        return res.end();
      }
      if (!timingSafeEqualStr(parseCookies(req)[COOKIE_NAME], token)) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Unauthorized — open the URL printed at startup (it contains the token).');
      }
    }

    try {
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'));
      }

      if (req.method === 'GET' && p === '/api/files') {
        return sendJson(res, 200, {
          roots: roots.map((r) => ({ label: r.label, dir: r.dir, exists: fs.existsSync(r.dir) })),
          files: await listFiles(),
        });
      }

      if (req.method === 'GET' && p === '/api/subtitles') {
        return sendJson(res, 200, { subtitles: listSubtitles() });
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/video/')) {
        const resolved = resolveFileId(decodeURIComponent(p.slice('/video/'.length)));
        if (!resolved) { res.writeHead(404); return res.end('Not found'); }
        const ext = path.extname(resolved.abs).toLowerCase();
        return serveFileRange(req, res, resolved.abs, resolved.stat, MIME[ext] || 'application/octet-stream');
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/cached/')) {
        const resolved = resolveFileId(decodeURIComponent(p.slice('/cached/'.length)));
        if (!resolved) { res.writeHead(404); return res.end('Not found'); }
        const cachePath = cachePathFor(resolved.abs, resolved.stat);
        let stat;
        try { stat = fs.statSync(cachePath); } catch { res.writeHead(404); return res.end('Not transcoded yet'); }
        return serveFileRange(req, res, cachePath, stat, 'video/mp4');
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/progressive/')) {
        const resolved = resolveFileId(decodeURIComponent(p.slice('/progressive/'.length)));
        if (!resolved) { res.writeHead(404); return res.end('Not found'); }
        return serveProgressive(req, res, resolved);
      }

      if (req.method === 'GET' && p.startsWith('/subtitles/')) {
        const id = decodeURIComponent(p.slice('/subtitles/'.length));
        // Either a subtitle file chosen from the folder, or a video file
        // id meaning "its sidecar subtitle".
        const direct = resolveSubtitleId(id);
        let sub = direct ? { path: direct.abs, format: direct.format } : null;
        if (!sub) {
          const resolved = resolveFileId(id);
          if (resolved) sub = subtitleFor(resolved.abs);
        }
        if (!sub) { res.writeHead(404); return res.end('No subtitles'); }
        const text = fs.readFileSync(sub.path, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(sub.format === 'srt' ? srtToVtt(text) : text);
      }

      if (req.method === 'POST' && p === '/api/transcode') {
        const body = await readBody(req);
        const resolved = resolveFileId(body.file);
        if (!resolved) return sendJson(res, 404, { error: 'file not found' });
        const job = enqueueTranscode(resolved);
        return sendJson(res, 200, jobStatus(job));
      }

      if (req.method === 'GET' && p === '/api/transcode/status') {
        const resolved = resolveFileId(u.searchParams.get('file'));
        if (!resolved) return sendJson(res, 404, { error: 'file not found' });
        return sendJson(res, 200, transcodeStatus(resolved));
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    } catch (e) {
      console.error(e);
      if (!res.headersSent) sendJson(res, 500, { error: String(e.message || e) });
      else res.end();
    }
  });

  return { server, roots, token, requireToken, cacheDir };
}

if (require.main === module) {
  const { server, roots, token, requireToken } = createServer();
  for (const r of roots) {
    try { fs.mkdirSync(r.dir, { recursive: true }); } catch {}
    console.log(`Video root [${r.label}]: ${r.dir}`);
  }
  server.listen(PORT, HOST, () => {
    console.log(`CloudShell Video listening on ${HOST}:${PORT}`);
    if (requireToken) console.log(`Open: http://127.0.0.1:${PORT}/?token=${token}`);
    else console.log(`Open via Web Preview, port ${PORT} (token auth OFF)`);
  });
}

module.exports = {
  createServer, defaultRoots, parseRange, resolveSafePath, decideDirect,
  cacheKey, srtToVtt, encodeFileId, decodeFileId, VIDEO_EXTS,
};
