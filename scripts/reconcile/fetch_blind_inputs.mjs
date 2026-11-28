#!/usr/bin/env node
/**
 * ブラインド入力取得スクリプト（fetch_blind_inputs.mjs）
 *
 * 絶対に「商品明細」の転記列（B〜I列：品目名〜低確信フラグ）を読み取らない。
 * 読み取るのは：
 *   - サークル一覧!A1:I
 *   - 商品明細!A1:A（配置のみ）と 商品明細!K1:N（照合列の空き確認のみ）
 *   - マスタ_語彙!A1:E
 *   - 運用ルール!A1:D
 * および画像退避先(Drive)のファイルのみ。
 */

import fs from 'node:fs';
import path from 'node:path';
import { parseDriveFileIds, detectImageExt, readSheetRange, runCli } from './common.mjs';

function parseArgs(argv) {
  const opts = { spaces: null, outDir: path.resolve('tmp_reconcile') };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--spaces' && argv[i + 1]) {
      opts.spaces = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--out' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv);
  const imagesDir = path.join(opts.outDir, 'images');
  fs.mkdirSync(imagesDir, { recursive: true });

  // 1. サークル一覧を読む
  const circleRows = readSheetRange('サークル一覧!A1:I500');
  const circleHeaders = circleRows[0] || [];
  const cIdx = {
    space: circleHeaders.indexOf('配置'),
    name: circleHeaders.indexOf('サークル名'),
    pn: circleHeaders.indexOf('PN'),
    x: circleHeaders.indexOf('Xアカウント'),
    drive: circleHeaders.indexOf('画像退避先(Drive)'),
    status: circleHeaders.indexOf('ステータス'),
  };

  // 2. 商品明細は A列(配置) と K〜N列(照合列) のみ読む（転記列 B〜I は読まない）
  const spaceColRows = readSheetRange('商品明細!A1:A3000');
  const reconColRows = readSheetRange('商品明細!K1:N3000');

  const spaceRowMap = new Map();
  for (let r = 1; r < spaceColRows.length; r++) {
    const space = String(spaceColRows[r]?.[0] ?? '').trim();
    if (!space) continue;
    const reconRow = reconColRows[r] || [];
    const hasRecon = reconRow.some((v) => String(v ?? '').trim() !== '');
    if (!spaceRowMap.has(space)) {
      spaceRowMap.set(space, []);
    }
    spaceRowMap.get(space).push({
      sheetRowNumber: r + 1, // 1-based sheet row
      hasRecon,
    });
  }

  // 3. マスタ_語彙を読む
  const vocabRows = readSheetRange('マスタ_語彙!A1:E100');
  const vocabHeaders = vocabRows[0] || [];
  const vIdx = {
    goods: vocabHeaders.indexOf('グッズ種類'),
    attr: vocabHeaders.indexOf('属性'),
    unit: vocabHeaders.indexOf('ユニット名'),
    members: vocabHeaders.indexOf('ユニット構成メンバー'),
    alias: vocabHeaders.indexOf('ユニット別名'),
  };
  const vocab = {
    goodsTypes: [],
    attributes: [],
    units: [],
  };
  for (let r = 1; r < vocabRows.length; r++) {
    const row = vocabRows[r] || [];
    const g = String(row[vIdx.goods] ?? '').trim();
    const a = String(row[vIdx.attr] ?? '').trim();
    const u = String(row[vIdx.unit] ?? '').trim();
    if (g) vocab.goodsTypes.push(g);
    if (a) vocab.attributes.push(a);
    if (u) {
      vocab.units.push({
        name: u,
        members: String(row[vIdx.members] ?? '').trim(),
        alias: String(row[vIdx.alias] ?? '').trim(),
      });
    }
  }

  // 4. 運用ルールを読む
  const ruleRows = readSheetRange('運用ルール!A1:D50');
  const ruleHeaders = ruleRows[0] || [];
  const rIdx = {
    no: ruleHeaders.indexOf('No.'),
    title: ruleHeaders.indexOf('項目'),
    rule: ruleHeaders.indexOf('ルール'),
    target: ruleHeaders.indexOf('適用先'),
  };
  const rules = [];
  for (let r = 1; r < ruleRows.length; r++) {
    const row = ruleRows[r] || [];
    const text = String(row[rIdx.rule] ?? '').trim();
    if (!text) continue;
    rules.push({
      no: String(row[rIdx.no] ?? '').trim(),
      title: String(row[rIdx.title] ?? '').trim(),
      rule: text,
      target: String(row[rIdx.target] ?? '').trim(),
    });
  }

  // 5. 対象サークルを抽出して Drive 画像をダウンロード
  const targets = [];
  for (let r = 1; r < circleRows.length; r++) {
    const row = circleRows[r] || [];
    const space = String(row[cIdx.space] ?? '').trim();
    if (!space) continue;

    if (opts.spaces) {
      if (!opts.spaces.includes(space)) continue;
    } else {
      const status = String(row[cIdx.status] ?? '').trim();
      if (status !== '転記済み') continue;
      const itemMeta = spaceRowMap.get(space) || [];
      if (itemMeta.length > 0 && itemMeta.every((m) => m.hasRecon)) continue;
    }

    const driveIds = parseDriveFileIds(row[cIdx.drive]);
    const imageFiles = [];
    for (let i = 0; i < driveIds.length; i++) {
      const fileId = driveIds[i];
      const safeSpace = space.replace(/[^a-zA-Z0-9_-]/g, '_');
      const tmpPath = path.join(imagesDir, `${safeSpace}_${i + 1}.tmp`);
      runCli('gdrive', ['readonly', 'download', fileId, '--out', tmpPath]);
      const ext = detectImageExt(tmpPath);
      const finalPath = path.join(imagesDir, `${safeSpace}_${i + 1}${ext}`);
      if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
      fs.renameSync(tmpPath, finalPath);
      imageFiles.push(finalPath);
    }

    const rowMeta = spaceRowMap.get(space) || [];
    targets.push({
      space,
      circleName: String(row[cIdx.name] ?? '').trim(),
      pn: String(row[cIdx.pn] ?? '').trim(),
      xAccount: String(row[cIdx.x] ?? '').trim(),
      status: String(row[cIdx.status] ?? '').trim(),
      imageFiles,
      sheetRows: rowMeta.map((m) => m.sheetRowNumber),
    });
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    blindMaskingNote: '転記列(商品明細!B:I)は未取得です',
    vocabulary: vocab,
    rules,
    targets,
  };

  const manifestPath = path.join(opts.outDir, 'blind_manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`Generated blind manifest: ${manifestPath} (targets: ${targets.length})`);
}

main();
