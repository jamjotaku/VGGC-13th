#!/usr/bin/env node
/**
 * 照合結果書き込みスクリプト（write_reconcile_results.mjs）
 *
 * 「商品明細」の照合列（K〜N列: 照合_品目名, 照合_価格, 照合_characters, 照合_goods_types）のみを
 * updateCells でピンポイント更新するバッチ JSON を生成（または直接適用）する。
 */

import fs from 'node:fs';
import path from 'node:path';
import { SHEET_ID_ITEMS, applyRawBatch, cellValue, readJsonFile, readSheetRange } from './common.mjs';

function parseArgs(argv) {
  const opts = {
    inputPath: '',
    headerJson: '',
    spacesJson: '',
    outBatch: '',
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' && argv[i + 1]) opts.inputPath = path.resolve(argv[++i]);
    else if (a === '--header-json' && argv[i + 1]) opts.headerJson = path.resolve(argv[++i]);
    else if (a === '--spaces-json' && argv[i + 1]) opts.spacesJson = path.resolve(argv[++i]);
    else if (a === '--out-batch' && argv[i + 1]) opts.outBatch = path.resolve(argv[++i]);
  }
  if (!opts.inputPath) {
    throw new Error('Usage: node write_reconcile_results.mjs --input <results.json> [--header-json <h.json> --spaces-json <s.json> --out-batch <batch.json>]');
  }
  return opts;
}

function readJsonOrSheet(filePath, range) {
  if (filePath) {
    const parsed = readJsonFile(filePath);
    if (Array.isArray(parsed)) return parsed;
    return parsed.values || parsed.rows || (parsed.data && parsed.data.values) || [];
  }
  return readSheetRange(range);
}

function toCommaString(val) {
  if (Array.isArray(val)) return val.map((v) => String(v ?? '').trim()).filter(Boolean).join('、');
  return String(val ?? '').trim();
}

function main() {
  const opts = parseArgs(process.argv);
  const resultsBySpace = JSON.parse(fs.readFileSync(opts.inputPath, 'utf8'));

  const headerRow = (readJsonOrSheet(opts.headerJson, '商品明細!A1:Q1')[0] || []).map((h) => String(h ?? '').trim());
  const colReconName = headerRow.indexOf('照合_品目名');
  const colReconPrice = headerRow.indexOf('照合_価格');
  const colReconChars = headerRow.indexOf('照合_characters');
  const colReconGoods = headerRow.indexOf('照合_goods_types');
  if (colReconName === -1 || colReconPrice === -1 || colReconChars === -1 || colReconGoods === -1) {
    throw new Error('照合列ヘッダーが見つかりません');
  }
  if (
    colReconPrice !== colReconName + 1 ||
    colReconChars !== colReconName + 2 ||
    colReconGoods !== colReconName + 3
  ) {
    throw new Error('照合列の並び順が想定（K〜N連続）と異なります');
  }

  const spaceColRows = readJsonOrSheet(opts.spacesJson, '商品明細!A1:A3000');
  const spaceRowMap = new Map();
  for (let r = 1; r < spaceColRows.length; r++) {
    const space = String(spaceColRows[r]?.[0] ?? '').trim();
    if (!space) continue;
    if (!spaceRowMap.has(space)) spaceRowMap.set(space, []);
    spaceRowMap.get(space).push(r);
  }

  const requests = [];
  let updatedSpaces = 0;

  for (const [space, items] of Object.entries(resultsBySpace)) {
    const rowIndices = spaceRowMap.get(space);
    if (!rowIndices || rowIndices.length === 0) {
      console.warn(`[WARN] 商品明細に行が見つかりません: ${space}`);
      continue;
    }

    const list = Array.isArray(items) ? items : [];
    const overflowItems = list.length > rowIndices.length ? list.slice(rowIndices.length) : [];

    for (let i = 0; i < rowIndices.length; i++) {
      const rowIndex = rowIndices[i];
      const item = list[i];

      let nameVal = '';
      let priceVal = '';
      let charsVal = '';
      let goodsVal = '';

      if (item) {
        nameVal = String(item.itemName ?? '').trim();
        priceVal = item.price === '' || item.price === null || item.price === undefined ? '' : item.price;
        charsVal = toCommaString(item.characters);
        goodsVal = toCommaString(item.goodsTypes);

        if (i === rowIndices.length - 1 && overflowItems.length > 0) {
          const extras = overflowItems.map(
            (ex) =>
              `[+追加抽出] ${String(ex.itemName ?? '').trim()} | 価格:${ex.price ?? ''} | chars:${toCommaString(ex.characters)} | goods:${toCommaString(ex.goodsTypes)}`
          );
          nameVal = `${nameVal}\n${extras.join('\n')}`;
        }
      }

      requests.push({
        updateCells: {
          range: {
            sheetId: SHEET_ID_ITEMS,
            startRowIndex: rowIndex,
            endRowIndex: rowIndex + 1,
            startColumnIndex: colReconName,
            endColumnIndex: colReconGoods + 1,
          },
          rows: [
            {
              values: [
                cellValue(nameVal),
                cellValue(priceVal),
                cellValue(charsVal),
                cellValue(goodsVal),
              ],
            },
          ],
          fields: 'userEnteredValue',
        },
      });
    }
    updatedSpaces++;
  }

  if (opts.outBatch) {
    fs.mkdirSync(path.dirname(opts.outBatch), { recursive: true });
    fs.writeFileSync(opts.outBatch, JSON.stringify({ requests }, null, 2), 'utf8');
    console.log(`Generated reconcile batch: ${opts.outBatch} (${updatedSpaces} spaces / ${requests.length} rows)`);
    return;
  }

  if (requests.length === 0) {
    console.log('更新対象がありませんでした。');
    return;
  }

  applyRawBatch(requests, path.dirname(opts.inputPath));
  console.log(`照合列の更新完了: ${updatedSpaces} サークル / ${requests.length} 行`);
}

main();
