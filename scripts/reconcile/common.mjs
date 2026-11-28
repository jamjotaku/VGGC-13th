import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const SPREADSHEET_ID = '1F0k0vAMxXQQyVkBTlfB3lUsZB1av_vewlA8S8hMRBQg';
export const SHEET_ID_ITEMS = 1; // 商品明細 sheetId

export function runCli(cmd, args) {
  const isWin = process.platform === 'win32';
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    shell: isWin,
    maxBuffer: 20 * 1024 * 1024,
  });
}

export function readJsonFile(filePath) {
  const buf = fs.readFileSync(filePath);
  let raw;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    raw = buf.subarray(2).toString('utf16le');
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    swapped.swap16();
    raw = swapped.toString('utf16le');
  } else {
    raw = buf.toString('utf8').replace(/^\uFEFF/, '');
  }
  return JSON.parse(raw);
}

export function readSheetRange(range) {
  const out = runCli('gsheets', ['readonly', 'read', SPREADSHEET_ID, range, '--json']);
  const parsed = JSON.parse(out);
  if (Array.isArray(parsed)) return parsed;
  return parsed.values || parsed.rows || (parsed.data && parsed.data.values) || [];
}

export function applyRawBatch(requests, workDir) {
  fs.mkdirSync(workDir, { recursive: true });
  const batchPath = path.join(workDir, `batch_${Date.now()}.json`);
  fs.writeFileSync(batchPath, JSON.stringify({ requests }, null, 2), 'utf8');
  try {
    return runCli('gsheets', ['mutate', 'raw-batch', SPREADSHEET_ID, '-f', batchPath]);
  } finally {
    try {
      fs.unlinkSync(batchPath);
    } catch {
      // ignore cleanup failure
    }
  }
}

export function parseTagList(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return [];
  if (s.startsWith('[') && s.endsWith(']')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) {
        return arr.map((v) => String(v ?? '').trim()).filter(Boolean);
      }
    } catch {
      // fall through
    }
  }
  return s
    .split(/[,、，\r\n]+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function normalizeText(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000・･/／()（）「」『』【】[\]]+/g, '')
    .trim();
}

export function parseDriveFileIds(cellText) {
  const s = String(cellText ?? '').trim();
  if (!s) return [];
  const ids = [];
  const regex = /(?:\/file\/d\/|[?&]id=)([a-zA-Z0-9_-]{10,})/g;
  let m;
  while ((m = regex.exec(s)) !== null) {
    if (!ids.includes(m[1])) ids.push(m[1]);
  }
  return ids;
}

export function detectImageExt(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf.length >= 4 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return '.gif';
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return '.webp';
  }
  return '.bin';
}

export function cellValue(val) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return { userEnteredValue: { numberValue: val } };
  }
  return { userEnteredValue: { stringValue: String(val ?? '') } };
}
