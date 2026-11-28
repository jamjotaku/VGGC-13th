#!/usr/bin/env node
/**
 * 機械的 Diff スクリプト（run_diff.mjs）
 *
 * 「商品明細」の転記列（品目名・価格・characters・goods_types）と
 * 照合列（照合_品目名・照合_価格・照合_characters・照合_goods_types）を
 * 配置単位で機械的にマッチング・比較し、「Diff」列（O列）のみを更新する。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  SHEET_ID_ITEMS,
  applyRawBatch,
  cellValue,
  normalizeText,
  parseTagList,
  readJsonFile,
  readSheetRange,
} from './common.mjs';

function parseArgs(argv) {
  const opts = { spaces: null, dryRun: false, itemsJson: '', outBatch: '' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--spaces' && argv[i + 1]) {
      opts.spaces = argv[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--dry-run') {
      opts.dryRun = true;
    } else if (a === '--items-json' && argv[i + 1]) {
      opts.itemsJson = path.resolve(argv[++i]);
    } else if (a === '--out-batch' && argv[i + 1]) {
      opts.outBatch = path.resolve(argv[++i]);
    }
  }
  return opts;
}

function normalizePrice(raw) {
  const s = String(raw ?? '').trim();
  if (s === '') return null;
  const cleaned = s.replace(/[,，円¥\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return s;
  return Number(cleaned);
}

function sameSet(arrA, arrB) {
  const a = [...new Set(arrA.map(normalizeText).filter(Boolean))].sort();
  const b = [...new Set(arrB.map(normalizeText).filter(Boolean))].sort();
  if (a.length !== b.length) return false;
  return a.every((v, idx) => v === b[idx]);
}

function bigramSimilarity(a, b) {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1.0;
  if (na.includes(nb) || nb.includes(na)) return 0.85;
  const bigrams = (s) => {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const ba = bigrams(na);
  const bb = bigrams(nb);
  if (ba.size === 0 || bb.size === 0) return 0;
  let inter = 0;
  for (const g of ba) if (bb.has(g)) inter++;
  return (2 * inter) / (ba.size + bb.size);
}

function parseReconCellGroup(nameRaw, priceRaw, charsRaw, goodsRaw) {
  const nameStr = String(nameRaw ?? '').trim();
  if (!nameStr) return [];
  const lines = nameStr.split(/\r?\n/);
  const mainName = lines[0].trim();
  const items = [
    {
      itemName: mainName,
      price: normalizePrice(priceRaw),
      characters: parseTagList(charsRaw),
      goodsTypes: parseTagList(goodsRaw),
    },
  ];
  for (let i = 1; i < lines.length; i++) {
    const m = lines[i].match(/^\[?\+追加抽出\]?\s*(.+?)\s*\|\s*価格:(.*?)\s*\|\s*chars:(.*?)\s*\|\s*goods:(.*)$/);
    if (m) {
      items.push({
        itemName: m[1].trim(),
        price: normalizePrice(m[2]),
        characters: parseTagList(m[3]),
        goodsTypes: parseTagList(m[4]),
      });
    }
  }
  return items;
}

function comparePair(src, rec) {
  const diffs = [];
  if (normalizeText(src.itemName) !== normalizeText(rec.itemName)) {
    diffs.push(`品目名(転記:${src.itemName} ≠ 照合:${rec.itemName})`);
  }
  if (src.price !== rec.price) {
    diffs.push(`価格(転記:${src.price ?? '空'} ≠ 照合:${rec.price ?? '空'})`);
  }
  if (!sameSet(src.characters, rec.characters)) {
    diffs.push(`characters(転記:[${src.characters.join(',')}] ≠ 照合:[${rec.characters.join(',')}])`);
  }
  if (!sameSet(src.goodsTypes, rec.goodsTypes)) {
    diffs.push(`goods_types(転記:[${src.goodsTypes.join(',')}] ≠ 照合:[${rec.goodsTypes.join(',')}])`);
  }
  return diffs.length === 0 ? '一致' : `不一致: ${diffs.join(' / ')}`;
}

function main() {
  const opts = parseArgs(process.argv);
  let rows;
  if (opts.itemsJson) {
    const parsed = readJsonFile(opts.itemsJson);
    rows = Array.isArray(parsed) ? parsed : (parsed.values || parsed.rows || (parsed.data && parsed.data.values) || []);
  } else {
    rows = readSheetRange('商品明細!A1:Q3000');
  }
  if (rows.length <= 1) {
    console.log('対象行がありません。');
    return;
  }

  const headers = rows[0].map((h) => String(h ?? '').trim());
  const idx = {
    space: headers.indexOf('配置'),
    name: headers.indexOf('品目名'),
    price: headers.indexOf('価格'),
    chars: headers.indexOf('characters'),
    goods: headers.indexOf('goods_types'),
    recName: headers.indexOf('照合_品目名'),
    recPrice: headers.indexOf('照合_価格'),
    recChars: headers.indexOf('照合_characters'),
    recGoods: headers.indexOf('照合_goods_types'),
    diff: headers.indexOf('Diff'),
  };
  for (const [k, v] of Object.entries(idx)) {
    if (v === -1) throw new Error(`必要な列が見つかりません: ${k}`);
  }

  const bySpace = new Map();
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const space = String(row[idx.space] ?? '').trim();
    if (!space) continue;
    if (opts.spaces && !opts.spaces.includes(space)) continue;
    if (!bySpace.has(space)) bySpace.set(space, []);
    bySpace.get(space).push({ rowIndex: r, row });
  }

  const requests = [];
  const summary = [];

  for (const [space, entries] of bySpace.entries()) {
    const srcItems = entries.map((e) => ({
      rowIndex: e.rowIndex,
      itemName: String(e.row[idx.name] ?? '').trim(),
      price: normalizePrice(e.row[idx.price]),
      characters: parseTagList(e.row[idx.chars]),
      goodsTypes: parseTagList(e.row[idx.goods]),
    }));

    const recItems = [];
    for (const e of entries) {
      recItems.push(
        ...parseReconCellGroup(
          e.row[idx.recName],
          e.row[idx.recPrice],
          e.row[idx.recChars],
          e.row[idx.recGoods]
        )
      );
    }

    if (recItems.length === 0) continue;

    const usedRec = new Set();
    const pairResults = new Map();
    const candidates = [];

    for (let i = 0; i < srcItems.length; i++) {
      for (let j = 0; j < recItems.length; j++) {
        let score = bigramSimilarity(srcItems[i].itemName, recItems[j].itemName);
        if (srcItems[i].price !== null && srcItems[i].price === recItems[j].price) score += 0.15;
        if (sameSet(srcItems[i].goodsTypes, recItems[j].goodsTypes)) score += 0.15;
        if (sameSet(srcItems[i].characters, recItems[j].characters)) score += 0.1;
        candidates.push({ i, j, score });
      }
    }
    candidates.sort((a, b) => b.score - a.score);

    const usedSrc = new Set();
    for (const c of candidates) {
      if (usedSrc.has(c.i) || usedRec.has(c.j)) continue;
      if (c.score < 0.35) continue;
      usedSrc.add(c.i);
      usedRec.add(c.j);
      pairResults.set(srcItems[c.i].rowIndex, comparePair(srcItems[c.i], recItems[c.j]));
    }

    for (let i = 0; i < srcItems.length; i++) {
      if (!usedSrc.has(i)) {
        pairResults.set(srcItems[i].rowIndex, `[転記のみ] 照合側で未検出(${srcItems[i].itemName})`);
      }
    }

    const recOnly = [];
    for (let j = 0; j < recItems.length; j++) {
      if (!usedRec.has(j)) {
        const r = recItems[j];
        recOnly.push(`[照合のみ] ${r.itemName} (価格:${r.price ?? '空'} / goods:${r.goodsTypes.join(',')})`);
      }
    }

    const lastRowIdx = entries[entries.length - 1].rowIndex;
    let matchCount = 0;
    let mismatchCount = 0;

    for (const e of entries) {
      let diffText = pairResults.get(e.rowIndex) || '';
      if (e.rowIndex === lastRowIdx && recOnly.length > 0) {
        diffText = diffText ? `${diffText}\n${recOnly.join('\n')}` : recOnly.join('\n');
      }
      if (diffText === '一致') matchCount++;
      else mismatchCount++;

      requests.push({
        updateCells: {
          range: {
            sheetId: SHEET_ID_ITEMS,
            startRowIndex: e.rowIndex,
            endRowIndex: e.rowIndex + 1,
            startColumnIndex: idx.diff,
            endColumnIndex: idx.diff + 1,
          },
          rows: [{ values: [cellValue(diffText)] }],
          fields: 'userEnteredValue',
        },
      });
    }

    summary.push({
      space,
      srcCount: srcItems.length,
      recCount: recItems.length,
      matchCount,
      mismatchCount,
      recOnlyCount: recOnly.length,
    });
  }

  if (opts.outBatch) {
    fs.mkdirSync(path.dirname(opts.outBatch), { recursive: true });
    fs.writeFileSync(opts.outBatch, JSON.stringify({ requests }, null, 2), 'utf8');
    console.log('Diffバッチ生成完了:', JSON.stringify(summary, null, 2));
    return;
  }

  if (opts.dryRun) {
    console.log('[DRY RUN] Diff summary:', JSON.stringify(summary, null, 2));
    return;
  }

  if (requests.length > 0) {
    applyRawBatch(requests, path.resolve('tmp_reconcile'));
  }
  console.log('Diff完了サマリ:', JSON.stringify(summary, null, 2));
}

main();
