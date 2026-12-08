import { hmacSha256Hex, randomToken, timingSafeEqualStr } from '../security/crypto.js';
import type { EdgeEnv, PlatformRepository, R2UploadedPartLike } from '../types.js';

export const ALLOWED_MEDIA_MIMES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'application/pdf'
] as const;

const ALLOWED_MIMES = new Set<string>(ALLOWED_MEDIA_MIMES);

export const MAX_D1_RAW_BYTES = 1_000_000;
export const MAX_D1_BASE64_CHARS = 1_400_000;
export const MAX_SINGLE_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_MULTIPART_FILE_BYTES = 1024 * 1024 * 1024; // 1 GB
export const MIN_MULTIPART_PART_BYTES = 5 * 1024 * 1024; // 5 MB (R2 minimum for non-final parts)
export const RECOMMENDED_MULTIPART_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB
export const MAX_MULTIPART_PART_BYTES = 16 * 1024 * 1024; // 16 MB per HTTP PUT chunk
export const MAX_MULTIPART_PARTS = 10_000;
const MULTIPART_TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

let ephemeralDevSecret: string | null = null;

function resolveMultipartSigningSecret(env?: EdgeEnv): string | null {
  const configured = env?.APP_ENCRYPTION_KEY?.trim();
  if (configured && configured.length >= 16) return configured;
  if (env?.DB && env.ALLOW_EPHEMERAL_MEMORY_FALLBACK !== 'true') {
    return null;
  }
  if (!ephemeralDevSecret) {
    ephemeralDevSecret = randomToken('mpsec', 24);
  }
  return ephemeralDevSecret;
}

function bytesToBase64Url(str: string): string {
  const utf8 = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < utf8.length; i += 1) bin += String.fromCharCode(utf8[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToString(b64u: string): string | null {
  try {
    const padded = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(out);
  } catch {
    return null;
  }
}

export interface BinaryHttpPayload {
  __binaryResponse: true;
  bytes: Uint8Array;
  contentType: string;
  cacheControl: string;
  totalSize?: number;
  rangeStart?: number;
  rangeEnd?: number;
  isPartial?: boolean;
}

export interface MediaCapabilitiesSummary {
  r2Bound: boolean;
  multipartSupported: boolean;
  maxSingleUploadBytes: number;
  maxMultipartFileBytes: number;
  minMultipartPartBytes: number;
  recommendedChunkBytes: number;
  allowedMimeTypes: string[];
}

export interface MultipartSessionClaims {
  id: string;
  uploadId: string;
  r2Key: string;
  userId: number;
  blogId: number;
  filename: string;
  mimeType: string;
  totalBytes: number;
  exp: number;
}

export function getMediaCapabilities(env?: EdgeEnv): MediaCapabilitiesSummary {
  const bucket = env?.MEDIA_BUCKET;
  const r2Bound = Boolean(bucket);
  const multipartSupported = Boolean(
    bucket &&
      typeof bucket.createMultipartUpload === 'function' &&
      typeof bucket.resumeMultipartUpload === 'function'
  );
  return {
    r2Bound,
    multipartSupported,
    maxSingleUploadBytes: r2Bound ? MAX_SINGLE_UPLOAD_BYTES : MAX_D1_RAW_BYTES,
    maxMultipartFileBytes: MAX_MULTIPART_FILE_BYTES,
    minMultipartPartBytes: MIN_MULTIPART_PART_BYTES,
    recommendedChunkBytes: RECOMMENDED_MULTIPART_CHUNK_BYTES,
    allowedMimeTypes: [...ALLOWED_MEDIA_MIMES]
  };
}

export function isBinaryHttpPayload(val: unknown): val is BinaryHttpPayload {
  return Boolean(val && typeof val === 'object' && (val as BinaryHttpPayload).__binaryResponse === true);
}

export function inferPlannerMediaType(mimeType: string): 'IMAGE' | 'VIDEO' | 'DOCUMENT' {
  const mime = mimeType.trim().toLowerCase();
  if (mime.startsWith('video/')) return 'VIDEO';
  if (mime === 'application/pdf') return 'DOCUMENT';
  return 'IMAGE';
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
  const bin = atob(clean.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function matchesMediaMagicBytes(mime: string, bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  switch (mime) {
    case 'image/png':
      return (
        bytes.byteLength >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    case 'image/jpeg':
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/gif':
      return (
        bytes.byteLength >= 6 &&
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38 &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) &&
        bytes[5] === 0x61
      );
    case 'image/webp':
      return (
        bytes.byteLength >= 12 &&
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
      );
    case 'video/mp4':
      return (
        bytes.byteLength >= 8 &&
        bytes[4] === 0x66 &&
        bytes[5] === 0x74 &&
        bytes[6] === 0x79 &&
        bytes[7] === 0x70
      );
    case 'video/quicktime': {
      if (bytes.byteLength < 8) return false;
      const box = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
      return box === 'ftyp' || box === 'moov' || box === 'wide' || box === 'free' || box === 'mdat';
    }
    case 'video/webm':
      return (
        bytes[0] === 0x1a &&
        bytes[1] === 0x45 &&
        bytes[2] === 0xdf &&
        bytes[3] === 0xa3
      );
    case 'application/pdf':
      return (
        bytes.byteLength >= 5 &&
        bytes[0] === 0x25 && // %
        bytes[1] === 0x50 && // P
        bytes[2] === 0x44 && // D
        bytes[3] === 0x46 && // F
        bytes[4] === 0x2d // -
      );
    default:
      return false;
  }
}

export function parseHttpByteRange(
  header: string | undefined,
  totalSize: number
): { start: number; end: number; length: number } | 'none' | 'invalid' {
  if (!header || !header.trim()) return 'none';
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return 'invalid';
  const spec = trimmed.slice(6).trim();
  // Single byte range only (reject multi-range to keep edge memory bounded)
  if (!spec || spec.includes(',')) return 'invalid';
  const dash = spec.indexOf('-');
  if (dash < 0 || totalSize <= 0) return 'invalid';
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();

  if (startStr === '' && endStr === '') return 'invalid';

  let start: number;
  let end: number;
  if (startStr === '') {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    if (!Number.isInteger(start) || start < 0 || start >= totalSize) return 'invalid';
    if (endStr === '') {
      end = totalSize - 1;
    } else {
      end = Number(endStr);
      if (!Number.isInteger(end) || end < start) return 'invalid';
      end = Math.min(end, totalSize - 1);
    }
  }
  return { start, end, length: end - start + 1 };
}

export async function signMultipartUploadToken(
  claims: MultipartSessionClaims,
  env?: EdgeEnv
): Promise<string | null> {
  const secret = resolveMultipartSigningSecret(env);
  if (!secret) return null;
  const payloadB64 = bytesToBase64Url(JSON.stringify(claims));
  const sig = await hmacSha256Hex(secret, `voutio-r2-mp:${payloadB64}`);
  return `${payloadB64}.${sig}`;
}

export async function verifyMultipartUploadToken(
  token: string | undefined,
  expectedUploadId: string,
  env?: EdgeEnv
): Promise<MultipartSessionClaims | null> {
  if (!token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot >= token.length - 1) return null;
  const payloadB64 = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);
  const secret = resolveMultipartSigningSecret(env);
  if (!secret) return null;
  const expectedSig = await hmacSha256Hex(secret, `voutio-r2-mp:${payloadB64}`);
  if (!timingSafeEqualStr(providedSig, expectedSig)) return null;

  const decoded = base64UrlToString(payloadB64);
  if (!decoded) return null;
  try {
    const parsed = JSON.parse(decoded) as MultipartSessionClaims;
    if (
      !parsed ||
      typeof parsed.id !== 'string' ||
      parsed.uploadId !== expectedUploadId ||
      typeof parsed.r2Key !== 'string' ||
      !parsed.r2Key.startsWith(`brands/${parsed.blogId}/`) ||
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

export async function initMultipartMediaUpload(params: {
  env?: EdgeEnv;
  userId: number;
  blogId: number;
  filename: string;
  mimeType: string;
  totalBytes: number;
}): Promise<
  | {
      id: string;
      uploadId: string;
      uploadToken: string;
      mimeType: string;
      mediaType: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
      totalBytes: number;
      chunkSizeBytes: number;
      minPartBytes: number;
      expiresAt: string;
    }
  | { status: number; code: string; error: string }
> {
  const bucket = params.env?.MEDIA_BUCKET;
  if (!bucket || typeof bucket.createMultipartUpload !== 'function') {
    return {
      status: 501,
      code: 'R2_NOT_CONFIGURED',
      error:
        'Cloudflare R2 (MEDIA_BUCKET) is not enabled on this deployment yet. Enable R2 in Cloudflare Dashboard, create bucket "beeloft-metric-media", and uncomment [[r2_buckets]] in wrangler.toml for large multipart uploads (up to 1 GB). Assets <= 1 MB continue using single-shot upload.'
    };
  }

  const mime = String(params.mimeType || '').trim().toLowerCase();
  if (!ALLOWED_MIMES.has(mime)) {
    return {
      status: 400,
      code: 'UNSUPPORTED_MIME',
      error: `Unsupported media type "${mime}". Allowed: PNG, JPEG, WEBP, GIF, MP4, WEBM, MOV (video/quicktime), PDF.`
    };
  }

  const totalBytes = Number(params.totalBytes);
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    return { status: 400, code: 'INVALID_SIZE', error: 'totalBytes must be a positive integer.' };
  }
  if (totalBytes > MAX_MULTIPART_FILE_BYTES) {
    return {
      status: 413,
      code: 'FILE_TOO_LARGE',
      error: 'File exceeds the 1 GB R2 multipart upload limit.'
    };
  }

  const id = randomToken('med', 10);
  const safeName = (params.filename || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const r2Key = `brands/${params.blogId}/${id}-${safeName}`;
  const exp = Date.now() + MULTIPART_TOKEN_TTL_MS;

  const mp = await bucket.createMultipartUpload(r2Key, {
    httpMetadata: { contentType: mime }
  });

  const uploadToken = await signMultipartUploadToken(
    {
      id,
      uploadId: mp.uploadId,
      r2Key,
      userId: params.userId,
      blogId: params.blogId,
      filename: safeName,
      mimeType: mime,
      totalBytes: Math.floor(totalBytes),
      exp
    },
    params.env
  );
  if (!uploadToken) {
    await mp.abort().catch(() => {});
    return {
      status: 503,
      code: 'ENCRYPTION_KEY_REQUIRED',
      error: 'APP_ENCRYPTION_KEY must be configured before initiating production multipart uploads.'
    };
  }

  return {
    id,
    uploadId: mp.uploadId,
    uploadToken,
    mimeType: mime,
    mediaType: inferPlannerMediaType(mime),
    totalBytes: Math.floor(totalBytes),
    chunkSizeBytes: RECOMMENDED_MULTIPART_CHUNK_BYTES,
    minPartBytes: MIN_MULTIPART_PART_BYTES,
    expiresAt: new Date(exp).toISOString()
  };
}

export async function uploadMultipartMediaPart(params: {
  env?: EdgeEnv;
  claims: MultipartSessionClaims;
  partNumber: number;
  bytes: Uint8Array;
}): Promise<{ partNumber: number; etag: string; sizeBytes: number } | { status: number; error: string }> {
  const bucket = params.env?.MEDIA_BUCKET;
  if (!bucket || typeof bucket.resumeMultipartUpload !== 'function') {
    return { status: 501, error: 'Cloudflare R2 (MEDIA_BUCKET) is not configured.' };
  }
  if (!Number.isInteger(params.partNumber) || params.partNumber < 1 || params.partNumber > MAX_MULTIPART_PARTS) {
    return { status: 400, error: `partNumber must be an integer between 1 and ${MAX_MULTIPART_PARTS}.` };
  }
  if (!params.bytes || params.bytes.byteLength === 0) {
    return { status: 400, error: 'Uploaded chunk is empty.' };
  }
  if (params.bytes.byteLength > MAX_MULTIPART_PART_BYTES) {
    return { status: 413, error: 'Single multipart chunk exceeds 16 MB limit.' };
  }
  if (params.partNumber === 1 && !matchesMediaMagicBytes(params.claims.mimeType, params.bytes)) {
    return {
      status: 400,
      error: `Uploaded file binary signature does not match declared media type "${params.claims.mimeType}".`
    };
  }

  const mp = bucket.resumeMultipartUpload(params.claims.r2Key, params.claims.uploadId);
  const uploaded = await mp.uploadPart(params.partNumber, params.bytes);
  return {
    partNumber: uploaded.partNumber,
    etag: uploaded.etag,
    sizeBytes: params.bytes.byteLength
  };
}

export async function completeMultipartMediaUpload(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  claims: MultipartSessionClaims;
  parts: R2UploadedPartLike[];
  origin: string;
}): Promise<
  | {
      id: string;
      url: string;
      mimeType: string;
      mediaType: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
      sizeBytes: number;
      storage: 'r2';
    }
  | { status: number; error: string }
> {
  const bucket = params.env?.MEDIA_BUCKET;
  if (!bucket || typeof bucket.resumeMultipartUpload !== 'function') {
    return { status: 501, error: 'Cloudflare R2 (MEDIA_BUCKET) is not configured.' };
  }
  if (!Array.isArray(params.parts) || params.parts.length === 0 || params.parts.length > MAX_MULTIPART_PARTS) {
    return { status: 400, error: 'At least one uploaded part is required to complete multipart upload.' };
  }

  const normalized: R2UploadedPartLike[] = [];
  const seen = new Set<number>();
  for (const p of params.parts) {
    const num = Number(p?.partNumber);
    const etag = typeof p?.etag === 'string' ? p.etag.trim() : '';
    if (!Number.isInteger(num) || num < 1 || num > MAX_MULTIPART_PARTS || !etag || seen.has(num)) {
      return { status: 400, error: 'Invalid or duplicate multipart partNumber/etag list.' };
    }
    seen.add(num);
    normalized.push({ partNumber: num, etag });
  }
  normalized.sort((a, b) => a.partNumber - b.partNumber);

  const mp = bucket.resumeMultipartUpload(params.claims.r2Key, params.claims.uploadId);
  await mp.complete(normalized);

  await params.repo.saveMediaAsset({
    id: params.claims.id,
    userId: params.claims.userId,
    blogId: params.claims.blogId,
    r2Key: params.claims.r2Key,
    mimeType: params.claims.mimeType,
    sizeBytes: params.claims.totalBytes,
    filename: params.claims.filename,
    dataBase64: null,
    createdAt: new Date().toISOString()
  });

  const baseOrigin = params.origin.replace(/\/+$/, '');
  return {
    id: params.claims.id,
    url: `${baseOrigin}/api/v2/media/${params.claims.id}`,
    mimeType: params.claims.mimeType,
    mediaType: inferPlannerMediaType(params.claims.mimeType),
    sizeBytes: params.claims.totalBytes,
    storage: 'r2'
  };
}

export async function abortMultipartMediaUpload(params: {
  env?: EdgeEnv;
  claims: MultipartSessionClaims;
}): Promise<{ ok: true } | { status: number; error: string }> {
  const bucket = params.env?.MEDIA_BUCKET;
  if (!bucket || typeof bucket.resumeMultipartUpload !== 'function') {
    return { status: 501, error: 'Cloudflare R2 (MEDIA_BUCKET) is not configured.' };
  }
  const mp = bucket.resumeMultipartUpload(params.claims.r2Key, params.claims.uploadId);
  await mp.abort();
  return { ok: true };
}

export async function uploadMediaObject(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  userId: number;
  blogId: number;
  filename: string;
  mimeType: string;
  dataBase64: string;
  origin: string;
}): Promise<
  | {
      id: string;
      url: string;
      mimeType: string;
      mediaType: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
      sizeBytes: number;
      storage: 'r2' | 'database';
    }
  | { error: string }
> {
  const mime = params.mimeType.trim().toLowerCase();
  if (!ALLOWED_MIMES.has(mime)) {
    return {
      error: `Unsupported media type "${mime}". Allowed: PNG, JPEG, WEBP, GIF, MP4, WEBM, MOV, PDF.`
    };
  }

  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(params.dataBase64);
  } catch {
    return { error: 'Invalid base64 media payload.' };
  }

  if (bytes.byteLength === 0) {
    return { error: 'Uploaded file is empty.' };
  }
  if (!matchesMediaMagicBytes(mime, bytes)) {
    return {
      error: `Uploaded file binary signature does not match declared media type "${mime}".`
    };
  }
  if (bytes.byteLength > MAX_SINGLE_UPLOAD_BYTES) {
    return {
      error: 'File exceeds 10 MB single-shot upload limit. Use R2 multipart upload for files up to 1 GB.'
    };
  }

  const cleanB64 = params.dataBase64.includes(',')
    ? params.dataBase64.slice(params.dataBase64.indexOf(',') + 1).trim()
    : params.dataBase64.trim();

  const hasR2 = Boolean(params.env?.MEDIA_BUCKET);
  if (!hasR2 && (bytes.byteLength > MAX_D1_RAW_BYTES || cleanB64.length > MAX_D1_BASE64_CHARS)) {
    return {
      error:
        'Files larger than 1 MB (1.4 MB base64-encoded) require Cloudflare R2 (MEDIA_BUCKET binding) to stay safely within D1 row size limits. Smaller images and PDFs work immediately.'
    };
  }

  const id = randomToken('med', 10);
  const safeName = (params.filename || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const r2Key = `brands/${params.blogId}/${id}-${safeName}`;

  if (params.env?.MEDIA_BUCKET) {
    await params.env.MEDIA_BUCKET.put(r2Key, bytes, {
      httpMetadata: { contentType: mime }
    });
  }

  await params.repo.saveMediaAsset({
    id,
    userId: params.userId,
    blogId: params.blogId,
    r2Key,
    mimeType: mime,
    sizeBytes: bytes.byteLength,
    filename: safeName,
    dataBase64: hasR2 ? null : cleanB64,
    createdAt: new Date().toISOString()
  });

  const baseOrigin = params.origin.replace(/\/+$/, '');
  return {
    id,
    url: `${baseOrigin}/api/v2/media/${id}`,
    mimeType: mime,
    mediaType: inferPlannerMediaType(mime),
    sizeBytes: bytes.byteLength,
    storage: hasR2 ? 'r2' : 'database'
  };
}

export async function readMediaObject(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  id: string;
  rangeHeader?: string;
}): Promise<BinaryHttpPayload | { rangeInvalid: true; totalSize: number } | null> {
  const row = await params.repo.getMediaAsset(params.id);
  if (!row) return null;

  if (params.env?.MEDIA_BUCKET) {
    const knownTotal = row.sizeBytes;
    const parsedRange =
      params.rangeHeader && knownTotal > 0
        ? parseHttpByteRange(params.rangeHeader, knownTotal)
        : 'none';
    if (parsedRange === 'invalid') {
      return { rangeInvalid: true, totalSize: knownTotal };
    }

    const obj =
      parsedRange !== 'none'
        ? await params.env.MEDIA_BUCKET.get(row.r2Key, {
            range: { offset: parsedRange.start, length: parsedRange.length }
          })
        : await params.env.MEDIA_BUCKET.get(row.r2Key);
    if (obj) {
      const ab = await obj.arrayBuffer();
      const totalSize = obj.size || row.sizeBytes || ab.byteLength;
      if (parsedRange !== 'none') {
        const raw = new Uint8Array(ab);
        const sliced =
          raw.byteLength === parsedRange.length
            ? raw
            : raw.subarray(parsedRange.start, parsedRange.end + 1);
        return {
          __binaryResponse: true,
          bytes: sliced,
          contentType: obj.httpMetadata?.contentType || row.mimeType,
          cacheControl: 'public, max-age=31536000, immutable',
          totalSize,
          rangeStart: parsedRange.start,
          rangeEnd: parsedRange.end,
          isPartial: true
        };
      }
      return {
        __binaryResponse: true,
        bytes: new Uint8Array(ab),
        contentType: obj.httpMetadata?.contentType || row.mimeType,
        cacheControl: 'public, max-age=31536000, immutable',
        totalSize
      };
    }
  }

  if (row.dataBase64) {
    const full = base64ToBytes(row.dataBase64);
    const totalSize = full.byteLength;
    const parsedRange = parseHttpByteRange(params.rangeHeader, totalSize);
    if (parsedRange === 'invalid') {
      return { rangeInvalid: true, totalSize };
    }
    if (parsedRange !== 'none') {
      return {
        __binaryResponse: true,
        bytes: full.subarray(parsedRange.start, parsedRange.end + 1),
        contentType: row.mimeType,
        cacheControl: 'public, max-age=31536000, immutable',
        totalSize,
        rangeStart: parsedRange.start,
        rangeEnd: parsedRange.end,
        isPartial: true
      };
    }
    return {
      __binaryResponse: true,
      bytes: full,
      contentType: row.mimeType,
      cacheControl: 'public, max-age=31536000, immutable',
      totalSize
    };
  }

  return null;
}
