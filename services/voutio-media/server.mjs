import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

export const ALLOWED_MIMES = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
  ['video/mp4', 'mp4'],
  ['video/webm', 'webm'],
  ['video/quicktime', 'mov'],
  ['application/pdf', 'pdf']
]);

const MEDIA_ID_RE = /^med_[A-Za-z0-9_-]{4,64}$/;
const UPLOAD_ID_RE = /^vmp_[A-Za-z0-9_-]{6,80}$/;

const DEFAULT_MAX_FILE_BYTES = 1024 * 1024 * 1024; // 1 GB
const DEFAULT_MAX_PART_BYTES = 16 * 1024 * 1024; // 16 MB per HTTP PUT chunk
const DEFAULT_MAX_SINGLE_BYTES = 16 * 1024 * 1024; // 16 MB single-shot PUT
const DEFAULT_MAX_STORAGE_BYTES = 85 * 1024 * 1024 * 1024; // 85 GB cap on 98 GB volume
const DEFAULT_MIN_FREE_DISK_BYTES = 5 * 1024 * 1024 * 1024; // Keep at least 5 GB free headroom
const DEFAULT_MAX_PARTS = 10_000;
const DEFAULT_TMP_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours for abandoned multipart uploads

export function matchesMagicBytes(mime, buf) {
  if (!buf || buf.length < 4) return false;
  switch (mime) {
    case 'image/png':
      return (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    case 'image/jpeg':
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case 'image/gif':
      return (
        buf.length >= 6 &&
        buf[0] === 0x47 &&
        buf[1] === 0x49 &&
        buf[2] === 0x46 &&
        buf[3] === 0x38 &&
        (buf[4] === 0x37 || buf[4] === 0x39) &&
        buf[5] === 0x61
      );
    case 'image/webp':
      return (
        buf.length >= 12 &&
        buf[0] === 0x52 &&
        buf[1] === 0x49 &&
        buf[2] === 0x46 &&
        buf[3] === 0x46 &&
        buf[8] === 0x57 &&
        buf[9] === 0x45 &&
        buf[10] === 0x42 &&
        buf[11] === 0x50
      );
    case 'video/mp4':
      return (
        buf.length >= 8 &&
        buf[4] === 0x66 &&
        buf[5] === 0x74 &&
        buf[6] === 0x79 &&
        buf[7] === 0x70
      );
    case 'video/quicktime': {
      if (buf.length < 8) return false;
      const box = buf.subarray(4, 8).toString('ascii');
      return box === 'ftyp' || box === 'moov' || box === 'wide' || box === 'free' || box === 'mdat';
    }
    case 'video/webm':
      return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    case 'application/pdf':
      return (
        buf.length >= 5 &&
        buf[0] === 0x25 &&
        buf[1] === 0x50 &&
        buf[2] === 0x44 &&
        buf[3] === 0x46 &&
        buf[4] === 0x2d
      );
    default:
      return false;
  }
}

export function parseByteRange(header, totalSize) {
  if (!header || !String(header).trim()) return 'none';
  const trimmed = String(header).trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return 'invalid';
  const spec = trimmed.slice(6).trim();
  if (!spec || spec.includes(',') || totalSize <= 0) return 'invalid';
  const dash = spec.indexOf('-');
  if (dash < 0) return 'invalid';
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();
  if (!startStr && !endStr) return 'invalid';

  let start;
  let end;
  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    if (!Number.isInteger(start) || start < 0 || start >= totalSize) return 'invalid';
    if (!endStr) {
      end = totalSize - 1;
    } else {
      end = Number(endStr);
      if (!Number.isInteger(end) || end < start) return 'invalid';
      end = Math.min(end, totalSize - 1);
    }
  }
  return { start, end, length: end - start + 1 };
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyUploadToken(token, expectedUploadId, secret) {
  if (typeof token !== 'string' || !token) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot >= token.length - 1) return null;
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`voutio-r2-mp:${payloadB64}`)
    .digest('hex');
  if (!safeEqual(sig, expectedSig)) return null;
  try {
    const padded = payloadB64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((payloadB64.length + 3) % 4);
    const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    if (
      !parsed ||
      typeof parsed.id !== 'string' ||
      !MEDIA_ID_RE.test(parsed.id) ||
      parsed.uploadId !== expectedUploadId ||
      !UPLOAD_ID_RE.test(parsed.uploadId) ||
      typeof parsed.mimeType !== 'string' ||
      !ALLOWED_MIMES.has(parsed.mimeType.toLowerCase()) ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function readStreamToFile(req, destPath, maxBytes) {
  const hash = crypto.createHash('sha256');
  const headerChunks = [];
  let headerBytes = 0;
  let totalBytes = 0;
  let exceeded = false;

  const ws = fs.createWriteStream(destPath, { flags: 'w', mode: 0o640 });
  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        exceeded = true;
        break;
      }
      hash.update(buf);
      if (headerBytes < 16) {
        const take = buf.subarray(0, 16 - headerBytes);
        headerChunks.push(take);
        headerBytes += take.length;
      }
      if (!ws.write(buf)) {
        await new Promise((resolve, reject) => {
          ws.once('drain', resolve);
          ws.once('error', reject);
        });
      }
    }
    await new Promise((resolve, reject) => {
      ws.end((err) => (err ? reject(err) : resolve()));
    });
  } catch (err) {
    ws.destroy();
    await fsp.rm(destPath, { force: true }).catch(() => {});
    throw err;
  }

  if (exceeded) {
    await fsp.rm(destPath, { force: true }).catch(() => {});
    return { exceeded: true, totalBytes };
  }
  return {
    exceeded: false,
    totalBytes,
    sha256: hash.digest('hex'),
    head: Buffer.concat(headerChunks)
  };
}

async function readJsonBody(req, maxBytes = 512 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw Object.assign(new Error('JSON body too large'), { statusCode: 413 });
    chunks.push(buf);
  }
  if (total === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

export function createVoutioMediaServer(options) {
  const rootDir = path.resolve(options.mediaRoot || '/mnt/voutio-media');
  const objectsDir = path.join(rootDir, 'objects');
  const tmpDir = path.join(rootDir, 'tmp');
  const secret = String(options.secret || '').trim();
  if (secret.length < 24) {
    throw new Error('MEDIA_SERVER_SECRET must be at least 24 characters.');
  }

  const maxFileBytes = Number(options.maxFileBytes) || DEFAULT_MAX_FILE_BYTES;
  const maxPartBytes = Number(options.maxPartBytes) || DEFAULT_MAX_PART_BYTES;
  const maxSingleBytes = Number(options.maxSingleBytes) || DEFAULT_MAX_SINGLE_BYTES;
  const maxStorageBytes = Number(options.maxStorageBytes) || DEFAULT_MAX_STORAGE_BYTES;
  const minFreeDiskBytes = Number(options.minFreeDiskBytes) || DEFAULT_MIN_FREE_DISK_BYTES;
  const tmpTtlMs = Number(options.tmpTtlMs) || DEFAULT_TMP_TTL_MS;
  const retentionDays = Math.max(0, Number(options.retentionDays) || 0);
  const allowedOrigins = new Set(
    String(
      options.allowedOrigins ||
        'https://beeloftmetric.biz.id,https://www.beeloftmetric.biz.id,https://voutio.app,https://www.voutio.app,http://localhost:5173'
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  fs.mkdirSync(objectsDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  const startedAt = Date.now();
  let cachedUsedBytes = 0;
  let cachedObjectCount = 0;
  let lastUsageScan = 0;

  async function scanUsage(force = false) {
    const now = Date.now();
    if (!force && now - lastUsageScan < 15_000) {
      return { usedBytes: cachedUsedBytes, objectCount: cachedObjectCount };
    }
    let used = 0;
    let count = 0;
    const entries = await fsp.readdir(objectsDir).catch(() => []);
    for (const name of entries) {
      if (!name.endsWith('.bin')) continue;
      const st = await fsp.stat(path.join(objectsDir, name)).catch(() => null);
      if (st && st.isFile()) {
        used += st.size;
        count += 1;
      }
    }
    cachedUsedBytes = used;
    cachedObjectCount = count;
    lastUsageScan = now;
    return { usedBytes: used, objectCount: count };
  }

  async function checkFreeDiskBytes() {
    if (typeof fsp.statfs === 'function') {
      const sf = await fsp.statfs(rootDir).catch(() => null);
      if (sf) return Number(sf.bavail) * Number(sf.bsize);
    }
    return null;
  }

  async function hasStorageCapacity(incomingBytes) {
    const { usedBytes } = await scanUsage();
    if (usedBytes + incomingBytes > maxStorageBytes) {
      return {
        ok: false,
        error: `Media storage quota reached (${Math.round(maxStorageBytes / 1024 ** 3)} GB hard limit).`
      };
    }
    const freeDisk = await checkFreeDiskBytes();
    if (freeDisk !== null && freeDisk - incomingBytes < minFreeDiskBytes) {
      return {
        ok: false,
        error: 'Insufficient free disk space on media volume (safety headroom reserved).'
      };
    }
    return { ok: true };
  }

  async function sweepStale() {
    const now = Date.now();
    let removedTmpDirs = 0;
    let removedObjects = 0;

    const tmpEntries = await fsp.readdir(tmpDir).catch(() => []);
    for (const name of tmpEntries) {
      if (!UPLOAD_ID_RE.test(name)) continue;
      const dirPath = path.join(tmpDir, name);
      const st = await fsp.stat(dirPath).catch(() => null);
      if (st && st.isDirectory() && now - st.mtimeMs > tmpTtlMs) {
        await fsp.rm(dirPath, { recursive: true, force: true }).catch(() => {});
        removedTmpDirs += 1;
      }
    }

    if (retentionDays > 0) {
      const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
      const objEntries = await fsp.readdir(objectsDir).catch(() => []);
      for (const name of objEntries) {
        if (!name.endsWith('.bin')) continue;
        const binPath = path.join(objectsDir, name);
        const st = await fsp.stat(binPath).catch(() => null);
        if (st && st.isFile() && st.mtimeMs < cutoff) {
          const id = name.slice(0, -4);
          await fsp.rm(binPath, { force: true }).catch(() => {});
          await fsp.rm(path.join(objectsDir, `${id}.json`), { force: true }).catch(() => {});
          removedObjects += 1;
        }
      }
      if (removedObjects > 0) await scanUsage(true);
    }

    return { removedTmpDirs, removedObjects };
  }

  function applyCommonHeaders(res, origin, isPublicMedia = false) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (isPublicMedia) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    } else if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
  }

  function sendJson(res, status, data, origin) {
    const body = JSON.stringify(data);
    applyCommonHeaders(res, origin, false);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body)
    });
    res.end(body);
  }

  function isInternalAuthed(req) {
    const provided = req.headers['x-voutio-media-secret'];
    return typeof provided === 'string' && safeEqual(provided, secret);
  }

  const server = http.createServer(async (req, res) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      if (method === 'OPTIONS') {
        const isPublicMedia = pathname.startsWith('/m/');
        applyCommonHeaders(res, origin, isPublicMedia);
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, PUT, POST, DELETE, OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, X-Upload-Token, Range, If-None-Match'
        );
        res.setHeader('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Range, ETag');
        res.setHeader('Access-Control-Max-Age', '86400');
        res.writeHead(204);
        res.end();
        return;
      }

      if (method === 'GET' && pathname === '/health') {
        const { usedBytes, objectCount } = await scanUsage();
        const freeDiskBytes = await checkFreeDiskBytes();
        const tmpList = await fsp.readdir(tmpDir).catch(() => []);
        const activeUploads = tmpList.filter((n) => UPLOAD_ID_RE.test(n)).length;
        sendJson(
          res,
          200,
          {
            ok: true,
            service: 'voutio-media',
            usedBytes,
            maxBytes: maxStorageBytes,
            freeDiskBytes,
            objectCount,
            activeUploads,
            retentionDays,
            uptimeSec: Math.floor((Date.now() - startedAt) / 1000)
          },
          origin
        );
        return;
      }

      // Public read-only streaming media endpoint: GET/HEAD /m/:id or /m/:id/:filename
      if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/m/')) {
        const parts = pathname.slice(3).split('/').filter(Boolean);
        const rawId = parts[0] || '';
        const dotIdx = rawId.indexOf('.');
        const id = dotIdx > 0 ? rawId.slice(0, dotIdx) : rawId;
        if (!MEDIA_ID_RE.test(id)) {
          sendJson(res, 404, { error: 'Media asset not found.' }, origin);
          return;
        }
        const binPath = path.join(objectsDir, `${id}.bin`);
        const metaPath = path.join(objectsDir, `${id}.json`);
        const st = await fsp.stat(binPath).catch(() => null);
        if (!st || !st.isFile()) {
          sendJson(res, 404, { error: 'Media asset not found.' }, origin);
          return;
        }
        const metaRaw = await fsp.readFile(metaPath, 'utf8').catch(() => '{}');
        const meta = JSON.parse(metaRaw || '{}');
        const mimeType = meta.mimeType || 'application/octet-stream';
        const etag = meta.etag || `"${id}-${st.size}"`;

        applyCommonHeaders(res, origin, true);
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('ETag', etag);

        if (req.headers['if-none-match'] === etag && !req.headers.range) {
          res.writeHead(304);
          res.end();
          return;
        }

        const parsedRange = parseByteRange(req.headers.range, st.size);
        if (parsedRange === 'invalid') {
          res.setHeader('Content-Range', `bytes */${st.size}`);
          res.writeHead(416);
          res.end();
          return;
        }

        if (parsedRange !== 'none') {
          res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${st.size}`);
          res.setHeader('Content-Length', String(parsedRange.length));
          res.writeHead(206);
          if (method === 'HEAD') {
            res.end();
            return;
          }
          const rs = fs.createReadStream(binPath, {
            start: parsedRange.start,
            end: parsedRange.end
          });
          rs.on('error', () => {
            if (!res.headersSent) res.writeHead(500);
            res.end();
          });
          rs.pipe(res);
          return;
        }

        res.setHeader('Content-Length', String(st.size));
        res.writeHead(200);
        if (method === 'HEAD') {
          res.end();
          return;
        }
        const rs = fs.createReadStream(binPath);
        rs.on('error', () => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
        rs.pipe(res);
        return;
      }

      // Direct browser OR Worker-proxied multipart chunk upload: PUT /multipart/:uploadId/part/:partNumber
      const partMatch = pathname.match(/^\/multipart\/([^/]+)\/part\/(\d+)$/);
      if (method === 'PUT' && partMatch) {
        const uploadId = decodeURIComponent(partMatch[1]);
        const partNumber = Number(partMatch[2]);
        const token =
          (typeof req.headers['x-upload-token'] === 'string' && req.headers['x-upload-token']) ||
          url.searchParams.get('uploadToken') ||
          '';
        const claims = verifyUploadToken(token, uploadId, secret);
        if (!claims) {
          sendJson(res, 401, { error: 'Invalid or expired multipart upload token.' }, origin);
          return;
        }
        if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > DEFAULT_MAX_PARTS) {
          sendJson(res, 400, { error: `partNumber must be between 1 and ${DEFAULT_MAX_PARTS}.` }, origin);
          return;
        }
        const declaredLen = Number(req.headers['content-length'] || '0');
        if (Number.isFinite(declaredLen) && declaredLen > maxPartBytes) {
          sendJson(res, 413, { error: 'Chunk exceeds 16 MB limit.' }, origin);
          return;
        }
        const cap = await hasStorageCapacity(declaredLen > 0 ? declaredLen : maxPartBytes);
        if (!cap.ok) {
          sendJson(res, 507, { error: cap.error }, origin);
          return;
        }

        const upDir = path.join(tmpDir, uploadId);
        await fsp.mkdir(upDir, { recursive: true });
        const partFile = path.join(upDir, `part-${String(partNumber).padStart(5, '0')}.bin`);
        const partTmp = `${partFile}.tmp-${Date.now()}`;
        const written = await readStreamToFile(req, partTmp, maxPartBytes);
        if (written.exceeded) {
          sendJson(res, 413, { error: 'Chunk exceeds 16 MB limit.' }, origin);
          return;
        }
        if (written.totalBytes === 0) {
          await fsp.rm(partTmp, { force: true }).catch(() => {});
          sendJson(res, 400, { error: 'Uploaded chunk is empty.' }, origin);
          return;
        }
        if (partNumber === 1 && !matchesMagicBytes(claims.mimeType.toLowerCase(), written.head)) {
          await fsp.rm(partTmp, { force: true }).catch(() => {});
          sendJson(
            res,
            400,
            { error: `Uploaded file binary signature does not match "${claims.mimeType}".` },
            origin
          );
          return;
        }
        await fsp.rename(partTmp, partFile);
        const nowTime = new Date();
        await fsp.utimes(upDir, nowTime, nowTime).catch(() => {});
        const etag = `"${written.sha256.slice(0, 32)}"`;
        sendJson(
          res,
          200,
          { data: { partNumber, etag, sizeBytes: written.totalBytes } },
          origin
        );
        return;
      }

      // Abort multipart upload (HMAC token OR internal secret): DELETE /multipart/:uploadId
      const abortMatch = pathname.match(/^\/(?:internal\/)?multipart\/([^/]+)$/);
      if (method === 'DELETE' && abortMatch) {
        const uploadId = decodeURIComponent(abortMatch[1]);
        if (!UPLOAD_ID_RE.test(uploadId)) {
          sendJson(res, 400, { error: 'Invalid uploadId.' }, origin);
          return;
        }
        const token =
          (typeof req.headers['x-upload-token'] === 'string' && req.headers['x-upload-token']) ||
          url.searchParams.get('uploadToken') ||
          '';
        if (!isInternalAuthed(req) && !verifyUploadToken(token, uploadId, secret)) {
          sendJson(res, 401, { error: 'Invalid or expired multipart upload token.' }, origin);
          return;
        }
        await fsp.rm(path.join(tmpDir, uploadId), { recursive: true, force: true }).catch(() => {});
        sendJson(res, 200, { ok: true }, origin);
        return;
      }

      // ---- Internal Worker-only endpoints below ----
      if (!pathname.startsWith('/internal/')) {
        sendJson(res, 404, { error: 'Not found.' }, origin);
        return;
      }
      if (!isInternalAuthed(req)) {
        sendJson(res, 401, { error: 'Unauthorized internal request.' }, origin);
        return;
      }

      // Single-shot object upload: PUT /internal/objects/:id
      const objMatch = pathname.match(/^\/internal\/objects\/([^/]+)$/);
      if (method === 'PUT' && objMatch) {
        const id = decodeURIComponent(objMatch[1]);
        if (!MEDIA_ID_RE.test(id)) {
          sendJson(res, 400, { error: 'Invalid media id.' }, origin);
          return;
        }
        const mime = String(req.headers['content-type'] || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        if (!ALLOWED_MIMES.has(mime)) {
          sendJson(res, 400, { error: `Unsupported mimeType "${mime}".` }, origin);
          return;
        }
        const declaredLen = Number(req.headers['content-length'] || '0');
        if (Number.isFinite(declaredLen) && declaredLen > maxSingleBytes) {
          sendJson(res, 413, { error: 'Payload exceeds single-shot upload limit.' }, origin);
          return;
        }
        const cap = await hasStorageCapacity(declaredLen > 0 ? declaredLen : maxSingleBytes);
        if (!cap.ok) {
          sendJson(res, 507, { error: cap.error }, origin);
          return;
        }
        const binPath = path.join(objectsDir, `${id}.bin`);
        const metaPath = path.join(objectsDir, `${id}.json`);
        const tmpFile = `${binPath}.tmp-${Date.now()}`;
        const written = await readStreamToFile(req, tmpFile, maxSingleBytes);
        if (written.exceeded) {
          sendJson(res, 413, { error: 'Payload exceeds single-shot upload limit.' }, origin);
          return;
        }
        if (written.totalBytes === 0) {
          await fsp.rm(tmpFile, { force: true }).catch(() => {});
          sendJson(res, 400, { error: 'Uploaded file is empty.' }, origin);
          return;
        }
        if (!matchesMagicBytes(mime, written.head)) {
          await fsp.rm(tmpFile, { force: true }).catch(() => {});
          sendJson(res, 400, { error: `Binary signature does not match "${mime}".` }, origin);
          return;
        }
        await fsp.rename(tmpFile, binPath);
        const ext = ALLOWED_MIMES.get(mime) || 'bin';
        const safeName = String(req.headers['x-media-filename'] || `${id}.${ext}`)
          .replace(/[^a-zA-Z0-9._-]/g, '_')
          .slice(0, 80);
        const meta = {
          id,
          blogId: Number(req.headers['x-media-blog-id'] || 0) || null,
          userId: Number(req.headers['x-media-user-id'] || 0) || null,
          filename: safeName,
          mimeType: mime,
          ext,
          sizeBytes: written.totalBytes,
          sha256: written.sha256,
          etag: `"${written.sha256.slice(0, 32)}"`,
          createdAt: new Date().toISOString()
        };
        await fsp.writeFile(metaPath, JSON.stringify(meta), { mode: 0o640 });
        cachedUsedBytes += written.totalBytes;
        cachedObjectCount += 1;
        sendJson(res, 200, { data: meta }, origin);
        return;
      }

      if (method === 'DELETE' && objMatch) {
        const id = decodeURIComponent(objMatch[1]);
        if (!MEDIA_ID_RE.test(id)) {
          sendJson(res, 400, { error: 'Invalid media id.' }, origin);
          return;
        }
        await fsp.rm(path.join(objectsDir, `${id}.bin`), { force: true }).catch(() => {});
        await fsp.rm(path.join(objectsDir, `${id}.json`), { force: true }).catch(() => {});
        await scanUsage(true);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }

      // Initialize multipart upload directory (capacity pre-check)
      if (method === 'POST' && pathname === '/internal/multipart/init') {
        const body = await readJsonBody(req);
        const mime = String(body.mimeType || '').trim().toLowerCase();
        const totalBytes = Number(body.totalBytes || 0);
        const uploadId = String(body.uploadId || '');
        if (!UPLOAD_ID_RE.test(uploadId)) {
          sendJson(res, 400, { error: 'Invalid uploadId.' }, origin);
          return;
        }
        if (!ALLOWED_MIMES.has(mime)) {
          sendJson(res, 400, { error: `Unsupported mimeType "${mime}".` }, origin);
          return;
        }
        if (!Number.isFinite(totalBytes) || totalBytes <= 0 || totalBytes > maxFileBytes) {
          sendJson(res, 413, { error: 'File size out of allowed bounds (max 1 GB).' }, origin);
          return;
        }
        const cap = await hasStorageCapacity(totalBytes);
        if (!cap.ok) {
          sendJson(res, 507, { error: cap.error }, origin);
          return;
        }
        await fsp.mkdir(path.join(tmpDir, uploadId), { recursive: true });
        sendJson(res, 200, { ok: true, uploadId }, origin);
        return;
      }

      // Assemble multipart parts via streaming (zero full-file RAM buffering!)
      const completeMatch = pathname.match(/^\/internal\/multipart\/([^/]+)\/complete$/);
      if (method === 'POST' && completeMatch) {
        const uploadId = decodeURIComponent(completeMatch[1]);
        if (!UPLOAD_ID_RE.test(uploadId)) {
          sendJson(res, 400, { error: 'Invalid uploadId.' }, origin);
          return;
        }
        const body = await readJsonBody(req);
        const id = String(body.id || '');
        const mime = String(body.mimeType || '').trim().toLowerCase();
        const parts = Array.isArray(body.parts) ? body.parts : [];
        if (!MEDIA_ID_RE.test(id) || !ALLOWED_MIMES.has(mime) || parts.length === 0) {
          sendJson(res, 400, { error: 'Invalid complete payload (id, mimeType, parts required).' }, origin);
          return;
        }

        const sorted = [];
        const seen = new Set();
        for (const p of parts) {
          const num = Number(p?.partNumber);
          const etag = typeof p?.etag === 'string' ? p.etag.trim() : '';
          if (!Number.isInteger(num) || num < 1 || num > DEFAULT_MAX_PARTS || !etag || seen.has(num)) {
            sendJson(res, 400, { error: 'Invalid or duplicate parts list.' }, origin);
            return;
          }
          seen.add(num);
          sorted.push({ partNumber: num, etag });
        }
        sorted.sort((a, b) => a.partNumber - b.partNumber);

        const upDir = path.join(tmpDir, uploadId);
        let expectedTotal = 0;
        for (const p of sorted) {
          const pf = path.join(upDir, `part-${String(p.partNumber).padStart(5, '0')}.bin`);
          const pst = await fsp.stat(pf).catch(() => null);
          if (!pst || !pst.isFile()) {
            sendJson(res, 400, { error: `Missing uploaded part ${p.partNumber}.` }, origin);
            return;
          }
          expectedTotal += pst.size;
        }
        if (expectedTotal <= 0 || expectedTotal > maxFileBytes) {
          sendJson(res, 413, { error: 'Combined multipart size exceeds 1 GB limit.' }, origin);
          return;
        }
        const cap = await hasStorageCapacity(expectedTotal);
        if (!cap.ok) {
          sendJson(res, 507, { error: cap.error }, origin);
          return;
        }

        const binPath = path.join(objectsDir, `${id}.bin`);
        const metaPath = path.join(objectsDir, `${id}.json`);
        const outTmp = `${binPath}.assembling-${Date.now()}`;
        const fullHash = crypto.createHash('sha256');
        const headChunks = [];
        let headLen = 0;
        let writtenTotal = 0;

        const ws = fs.createWriteStream(outTmp, { flags: 'w', mode: 0o640 });
        try {
          for (const p of sorted) {
            const pf = path.join(upDir, `part-${String(p.partNumber).padStart(5, '0')}.bin`);
            const partHash = crypto.createHash('sha256');
            for await (const chunk of fs.createReadStream(pf)) {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              partHash.update(buf);
              fullHash.update(buf);
              writtenTotal += buf.length;
              if (headLen < 16) {
                const take = buf.subarray(0, 16 - headLen);
                headChunks.push(take);
                headLen += take.length;
              }
              if (!ws.write(buf)) {
                await new Promise((resolve, reject) => {
                  ws.once('drain', resolve);
                  ws.once('error', reject);
                });
              }
            }
            const actualEtag = `"${partHash.digest('hex').slice(0, 32)}"`;
            const normProvided = p.etag.startsWith('"') ? p.etag : `"${p.etag}"`;
            if (!safeEqual(actualEtag, normProvided)) {
              throw Object.assign(new Error(`ETag mismatch on part ${p.partNumber}.`), { statusCode: 400 });
            }
          }
          await new Promise((resolve, reject) => {
            ws.end((err) => (err ? reject(err) : resolve()));
          });
        } catch (err) {
          ws.destroy();
          await fsp.rm(outTmp, { force: true }).catch(() => {});
          throw err;
        }

        const headBuf = Buffer.concat(headChunks);
        if (!matchesMagicBytes(mime, headBuf)) {
          await fsp.rm(outTmp, { force: true }).catch(() => {});
          sendJson(res, 400, { error: `Assembled file binary signature does not match "${mime}".` }, origin);
          return;
        }

        await fsp.rename(outTmp, binPath);
        const digest = fullHash.digest('hex');
        const ext = ALLOWED_MIMES.get(mime) || 'bin';
        const safeName = String(body.filename || `${id}.${ext}`)
          .replace(/[^a-zA-Z0-9._-]/g, '_')
          .slice(0, 80);
        const meta = {
          id,
          blogId: Number(body.blogId || 0) || null,
          userId: Number(body.userId || 0) || null,
          filename: safeName,
          mimeType: mime,
          ext,
          sizeBytes: writtenTotal,
          sha256: digest,
          etag: `"${digest.slice(0, 32)}"`,
          createdAt: new Date().toISOString()
        };
        await fsp.writeFile(metaPath, JSON.stringify(meta), { mode: 0o640 });
        await fsp.rm(upDir, { recursive: true, force: true }).catch(() => {});
        cachedUsedBytes += writtenTotal;
        cachedObjectCount += 1;

        sendJson(res, 200, { data: meta }, origin);
        return;
      }

      if (method === 'POST' && pathname === '/internal/cleanup') {
        const result = await sweepStale();
        sendJson(res, 200, { data: result }, origin);
        return;
      }

      sendJson(res, 404, { error: 'Unknown internal endpoint.' }, origin);
    } catch (err) {
      const code = Number(err?.statusCode) || 500;
      const msg = code >= 500 ? 'Internal media server error.' : String(err?.message || 'Bad request');
      if (code >= 500) {
        console.error('[voutio-media] error:', err?.message || err);
      }
      if (!res.headersSent) {
        sendJson(res, code, { error: msg }, origin);
      } else {
        res.end();
      }
    }
  });

  server.requestTimeout = 300_000;
  server.headersTimeout = 30_000;

  const sweepTimer = setInterval(() => {
    sweepStale().catch((err) => console.error('[voutio-media] sweep failed:', err?.message || err));
  }, 30 * 60 * 1000);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  return {
    server,
    sweepStale,
    scanUsage,
    stop() {
      clearInterval(sweepTimer);
      return new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

// Run directly as daemon when executed via `node server.mjs`
const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isMain) {
  const host = process.env.MEDIA_BIND_HOST || '127.0.0.1';
  const port = Number(process.env.MEDIA_BIND_PORT || 8790);
  const instance = createVoutioMediaServer({
    mediaRoot: process.env.MEDIA_ROOT || '/mnt/voutio-media',
    secret: process.env.MEDIA_SERVER_SECRET,
    maxStorageBytes: process.env.MEDIA_MAX_STORAGE_BYTES
      ? Number(process.env.MEDIA_MAX_STORAGE_BYTES)
      : DEFAULT_MAX_STORAGE_BYTES,
    retentionDays: process.env.MEDIA_RETENTION_DAYS ? Number(process.env.MEDIA_RETENTION_DAYS) : 0,
    allowedOrigins: process.env.MEDIA_ALLOWED_ORIGINS
  });

  instance.server.listen(port, host, () => {
    console.log(`[voutio-media] listening on http://${host}:${port}`);
  });

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      instance.stop().then(() => process.exit(0));
    });
  }
}
