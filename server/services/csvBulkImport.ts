import { sanitizePublicHttpsUrl } from '../security/authGuard.js';
import { sanitizeNetworkOverrides } from './plannerRevision.js';
import type { NetworkKey, NetworkPostOverride, PlannerMediaItem } from '../types.js';

export const MAX_CSV_BULK_ROWS = 100;

const NETWORK_ALIASES: Record<string, NetworkKey> = {
  instagram: 'instagram',
  ig: 'instagram',
  insta: 'instagram',
  facebook: 'facebook',
  fb: 'facebook',
  threads: 'threads',
  th: 'threads',
  tiktok: 'tiktok',
  tt: 'tiktok',
  youtube: 'youtube',
  yt: 'youtube',
  shorts: 'youtube',
  linkedin: 'linkedin',
  li: 'linkedin',
  in: 'linkedin',
  twitter: 'twitter',
  x: 'twitter',
  bluesky: 'bluesky',
  bsky: 'bluesky',
  pinterest: 'pinterest',
  pin: 'pinterest',
  telegram: 'telegram',
  tg: 'telegram',
  discord: 'discord',
  dc: 'discord'
};

export interface ParsedBulkPostInput {
  text: string;
  scheduledAt: string;
  networks: NetworkKey[];
  status: 'DRAFT' | 'SCHEDULED';
  firstComment: string;
  media: PlannerMediaItem[];
  notes: string;
  networkOverrides?: Partial<Record<NetworkKey, NetworkPostOverride>>;
}

export interface ParsedCsvRowResult {
  rowNumber: number;
  ok: boolean;
  errors: string[];
  post?: ParsedBulkPostInput;
}

export interface CsvBulkParseSummary {
  delimiter: ',' | ';';
  headers: string[];
  totalRows: number;
  validCount: number;
  errorCount: number;
  truncated: boolean;
  rows: ParsedCsvRowResult[];
}

function detectDelimiter(headerSample: string): ',' | ';' {
  let inQuotes = false;
  let commas = 0;
  let semis = 0;
  for (let i = 0; i < headerSample.length; i += 1) {
    const ch = headerSample[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === '\r' || ch === '\n') break;
      if (ch === ',') commas += 1;
      if (ch === ';') semis += 1;
    }
  }
  return semis > commas ? ';' : ',';
}

/** Pure RFC 4180 CSV parser supporting quoted multiline cells, escaped quotes (""), and UTF-8 BOM. */
export function parseRfc4180Csv(raw: string): { delimiter: ',' | ';'; records: string[][] } {
  const input = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const delimiter = detectDelimiter(input);
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) records.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) records.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) records.push(row);
  return { delimiter, records };
}

function normalizeHeaderKey(h: string): string {
  return h.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function inferMediaTypeFromUrl(url: string): 'IMAGE' | 'VIDEO' | 'DOCUMENT' {
  const clean = url.split('?')[0].split('#')[0].toLowerCase();
  if (clean.endsWith('.mp4') || clean.endsWith('.webm') || clean.endsWith('.mov')) return 'VIDEO';
  if (clean.endsWith('.pdf')) return 'DOCUMENT';
  return 'IMAGE';
}

function isTruthyFlag(val: string): boolean {
  const v = val.trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes' || v === 'y';
}

export function parsePlannerBulkCsv(
  rawCsv: string,
  options?: { defaultStatus?: 'DRAFT' | 'SCHEDULED'; maxRows?: number }
): CsvBulkParseSummary {
  const defaultStatus = options?.defaultStatus === 'SCHEDULED' ? 'SCHEDULED' : 'DRAFT';
  const maxRows = Math.max(1, Math.min(MAX_CSV_BULK_ROWS, options?.maxRows ?? MAX_CSV_BULK_ROWS));
  const { delimiter, records } = parseRfc4180Csv(String(rawCsv ?? ''));

  if (records.length === 0) {
    return {
      delimiter,
      headers: [],
      totalRows: 0,
      validCount: 0,
      errorCount: 0,
      truncated: false,
      rows: []
    };
  }

  const rawHeaders = records[0].map((h) => h.trim());
  const normHeaders = rawHeaders.map(normalizeHeaderKey);
  const colIndex = (...aliases: string[]): number => {
    for (const alias of aliases) {
      const idx = normHeaders.indexOf(alias);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const idxText = colIndex('text', 'caption', 'copy', 'content', 'message');
  const idxScheduled = colIndex('scheduledat', 'schedule', 'date', 'datetime', 'publishat');
  const idxNetworks = colIndex('networks', 'platforms', 'channels', 'network', 'platform');
  const idxStatus = colIndex('status', 'state');
  const idxFirstComment = colIndex('firstcomment', 'comment');
  const idxMedia = colIndex('mediaurls', 'mediaurl', 'media', 'attachments');
  const idxNotes = colIndex('notes', 'note');
  const idxIgPlacement = colIndex('igplacement', 'instagramplacement', 'placement');
  const idxCollabs = colIndex('collaborators', 'collab', 'collabs');
  const idxTitle = colIndex('title', 'headline');
  const idxBoardId = colIndex('boardid', 'pinterestboard');
  const idxLink = colIndex('link', 'url', 'destinationurl');
  const idxThreadParts = colIndex('threadparts', 'threads', 'thread');
  const idxTikTokMode = colIndex('tiktokmode', 'mode');
  const idxIsShort = colIndex('isshort', 'short', 'youtubeshorts');
  const idxPrivacy = colIndex('privacylevel', 'privacy');

  const dataRows = records.slice(1);
  const truncated = dataRows.length > maxRows;
  const bounded = dataRows.slice(0, maxRows);
  const rows: ParsedCsvRowResult[] = [];

  for (let i = 0; i < bounded.length; i += 1) {
    const r = bounded[i];
    const rowNumber = i + 2;
    const cell = (idx: number) => (idx >= 0 && idx < r.length ? String(r[idx] ?? '').trim() : '');
    const errors: string[] = [];

    const text = cell(idxText);
    if (!text) errors.push('Missing required caption/text column.');

    const scheduledAt = cell(idxScheduled);
    if (!scheduledAt) errors.push('Missing required scheduledAt/date column.');

    const rawNets = cell(idxNetworks);
    const networks: NetworkKey[] = [];
    if (!rawNets) {
      errors.push('Missing required networks/platforms column.');
    } else {
      const tokens = rawNets
        .split(/[,|;\s]+/)
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      for (const tok of tokens) {
        const mapped = NETWORK_ALIASES[tok];
        if (!mapped) {
          errors.push(`Unknown or unsupported publishing network "${tok}".`);
        } else if (!networks.includes(mapped)) {
          networks.push(mapped);
        }
      }
      if (networks.length === 0 && errors.length === 0) {
        errors.push('At least one valid network is required.');
      }
    }

    const rawStatus = cell(idxStatus).toUpperCase();
    let status: 'DRAFT' | 'SCHEDULED' = defaultStatus;
    if (rawStatus) {
      if (rawStatus === 'DRAFT' || rawStatus === 'SCHEDULED') {
        status = rawStatus;
      } else {
        errors.push(`Invalid status "${rawStatus}". Only DRAFT or SCHEDULED is allowed in bulk import.`);
      }
    }

    const media: PlannerMediaItem[] = [];
    const rawMedia = cell(idxMedia);
    if (rawMedia) {
      const urls = rawMedia
        .split(/[|\s]+/)
        .map((u) => u.trim())
        .filter(Boolean);
      for (const rawUrl of urls) {
        const isInternal = /^\/api\/v2\/media\/med_[a-zA-Z0-9_-]+$/.test(rawUrl);
        const safe = isInternal ? rawUrl : sanitizePublicHttpsUrl(rawUrl);
        if (!safe) {
          errors.push(`Rejected unsafe or non-HTTPS media URL "${rawUrl.slice(0, 80)}".`);
          continue;
        }
        media.push({ url: safe, type: inferMediaTypeFromUrl(safe) });
      }
    }

    const rawOverrides: Partial<Record<NetworkKey, NetworkPostOverride>> = {};
    const igPlacement = cell(idxIgPlacement).toUpperCase();
    const collabsRaw = cell(idxCollabs);
    if (igPlacement || collabsRaw) {
      const igOv: NetworkPostOverride = {};
      if (igPlacement === 'FEED' || igPlacement === 'REELS' || igPlacement === 'STORY') {
        igOv.igPlacement = igPlacement;
      } else if (igPlacement) {
        errors.push(`Invalid igPlacement "${igPlacement}". Expected FEED, REELS, or STORY.`);
      }
      if (collabsRaw) {
        igOv.collaborators = collabsRaw
          .split(/[,|;\s]+/)
          .map((c) => c.replace(/^@+/, '').trim())
          .filter(Boolean);
      }
      rawOverrides.instagram = igOv;
    }

    const title = cell(idxTitle);
    const privacy = cell(idxPrivacy);
    const isShort = isTruthyFlag(cell(idxIsShort));
    if (networks.includes('youtube') && (title || isShort || privacy)) {
      rawOverrides.youtube = {
        ...(title ? { title } : {}),
        ...(isShort ? { isShort: true } : {}),
        ...(privacy ? { privacyLevel: privacy as NetworkPostOverride['privacyLevel'] } : {})
      };
    }

    const boardId = cell(idxBoardId);
    const link = cell(idxLink);
    if (networks.includes('pinterest') && (title || boardId || link)) {
      rawOverrides.pinterest = {
        ...(title ? { title } : {}),
        ...(boardId ? { boardId } : {}),
        ...(link ? { link } : {})
      };
    }

    if (networks.includes('linkedin') && title) {
      rawOverrides.linkedin = { title };
    }

    const tiktokMode = cell(idxTikTokMode).toUpperCase();
    if (networks.includes('tiktok') && (tiktokMode || title || privacy)) {
      if (tiktokMode && tiktokMode !== 'DIRECT_POST' && tiktokMode !== 'DRAFT_INBOX') {
        errors.push(`Invalid tiktokMode "${tiktokMode}". Expected DIRECT_POST or DRAFT_INBOX.`);
      } else {
        rawOverrides.tiktok = {
          ...(tiktokMode ? { mode: tiktokMode as 'DIRECT_POST' | 'DRAFT_INBOX' } : {}),
          ...(title ? { title } : {}),
          ...(privacy ? { privacyLevel: privacy as NetworkPostOverride['privacyLevel'] } : {})
        };
      }
    }

    const threadRaw = cell(idxThreadParts);
    if (threadRaw) {
      const parts = threadRaw
        .split('||')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length > 11) {
        errors.push(`Threads supports at most 11 multi-part items (${parts.length} provided).`);
      } else if (parts.length > 0) {
        rawOverrides.threads = { threadParts: parts };
      }
    }

    const networkOverrides = sanitizeNetworkOverrides(rawOverrides);
    if (errors.length > 0) {
      rows.push({ rowNumber, ok: false, errors });
    } else {
      rows.push({
        rowNumber,
        ok: true,
        errors: [],
        post: {
          text,
          scheduledAt,
          networks,
          status,
          firstComment: cell(idxFirstComment),
          media,
          notes: cell(idxNotes),
          ...(networkOverrides ? { networkOverrides } : {})
        }
      });
    }
  }

  const validCount = rows.filter((r) => r.ok).length;
  return {
    delimiter,
    headers: rawHeaders,
    totalRows: bounded.length,
    validCount,
    errorCount: rows.length - validCount,
    truncated,
    rows
  };
}
