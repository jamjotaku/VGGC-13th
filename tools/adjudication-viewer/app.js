(function (root) {
  'use strict';

  function parseDriveFileIds(cellText) {
    const s = String(cellText ?? '').trim();
    if (!s) return [];
    const ids = [];
    const rx = /(?:\/file\/d\/|[?&]id=)([a-zA-Z0-9_-]{10,})/g;
    let m;
    while ((m = rx.exec(s)) !== null) {
      if (!ids.includes(m[1])) ids.push(m[1]);
    }
    return ids;
  }

  function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * サークルの Drive ファイル ID 配列とローカル画像ファイル群を対応づける。
   * 1. ファイル名に Drive ID を含むファイルを優先
   * 2. なければ `<配置>_<1-based順番>.<ext>` にフォールバック
   */
  function matchCircleImages(driveCellText, space, fileEntries) {
    const ids = parseDriveFileIds(driveCellText);
    const entries = Array.isArray(fileEntries) ? fileEntries : [];
    const safeSpace = String(space || '').replace(/[^a-zA-Z0-9_-]/g, '_');

    return ids.map((fileId, idx) => {
      let matched = entries.find((f) => String(f.name || '').includes(fileId)) || null;
      if (!matched && space) {
        const rx = new RegExp(
          `^(?:${escapeRegex(space)}|${escapeRegex(safeSpace)})_${idx + 1}\\.(?:jpg|jpeg|png|webp|gif|bmp)$`,
          'i'
        );
        matched = entries.find((f) => rx.test(String(f.name || ''))) || null;
      }
      return {
        index: idx + 1,
        fileId,
        matched,
        driveUrl: `https://drive.google.com/file/d/${fileId}/view`,
      };
    });
  }

  function sheetToObjects(sheetObj) {
    if (!sheetObj || !Array.isArray(sheetObj.headers) || !Array.isArray(sheetObj.rows)) {
      return [];
    }
    const headers = sheetObj.headers.map((h) => String(h ?? '').trim());
    return sheetObj.rows.map((row, idx) => {
      const obj = { _rowNumber: idx + 2 };
      for (let c = 0; c < headers.length; c++) {
        if (headers[c]) {
          obj[headers[c]] = row[c] !== undefined && row[c] !== null ? String(row[c]) : '';
        }
      }
      return obj;
    });
  }

  function normalizeCompareText(raw) {
    return String(raw ?? '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\u3000・･/／()（）「」『』【】[\]]+/g, '')
      .trim();
  }

  function normalizeComparePrice(raw) {
    const s = String(raw ?? '').trim().replace(/[,，円¥\s]/g, '');
    return s;
  }

  function normalizeTagSet(raw) {
    return String(raw ?? '')
      .split(/[,、，\r\n]+/)
      .map((s) => normalizeCompareText(s))
      .filter(Boolean)
      .sort()
      .join('|');
  }

  function detectFieldDiffs(itemRow) {
    const diffText = String(itemRow['Diff'] || '').trim();
    const flags = {
      品目名: diffText.includes('品目名(') || normalizeCompareText(itemRow['品目名']) !== normalizeCompareText(itemRow['照合_品目名']),
      価格: diffText.includes('価格(') || normalizeComparePrice(itemRow['価格']) !== normalizeComparePrice(itemRow['照合_価格']),
      characters: diffText.includes('characters(') || normalizeTagSet(itemRow['characters']) !== normalizeTagSet(itemRow['照合_characters']),
      goods_types: diffText.includes('goods_types(') || normalizeTagSet(itemRow['goods_types']) !== normalizeTagSet(itemRow['照合_goods_types']),
    };
    return flags;
  }

  function isItemNeedsAdjudication(itemRow) {
    const diff = String(itemRow['Diff'] || '').trim();
    const gas = String(itemRow['機械検証(GAS)'] || '').trim();
    const lowConf = String(itemRow['低確信フラグ'] || '').trim();
    const hasDiffIssue = diff !== '' && diff !== '一致';
    const hasGasIssue = gas !== '' && gas !== 'OK';
    const hasLowConf = lowConf !== '';
    return hasDiffIssue || hasGasIssue || hasLowConf;
  }

  function buildAdjudicationDataset(snapshot) {
    const exportedAt = snapshot?.exportedAt || '';
    const circlesRaw = sheetToObjects(snapshot?.sheets?.['サークル一覧']);
    const itemsRaw = sheetToObjects(snapshot?.sheets?.['商品明細']);

    const itemsBySpace = new Map();
    for (const item of itemsRaw) {
      const space = String(item['配置'] || '').trim();
      if (!space) continue;
      if (!itemsBySpace.has(space)) itemsBySpace.set(space, []);
      const needsAdjudication = isItemNeedsAdjudication(item);
      const fieldDiffs = detectFieldDiffs(item);
      itemsBySpace.get(space).push({
        ...item,
        _itemKey: `${space}::${item._rowNumber}`,
        _needsAdjudication: needsAdjudication,
        _fieldDiffs: fieldDiffs,
      });
    }

    const circles = circlesRaw
      .filter((c) => String(c['配置'] || '').trim() !== '')
      .map((c) => {
        const space = String(c['配置'] || '').trim();
        const items = itemsBySpace.get(space) || [];
        const issueCount = items.filter((it) => it._needsAdjudication).length;
        return {
          ...c,
          space,
          items,
          issueCount,
        };
      });

    return {
      exportedAt,
      spreadsheetTitle: snapshot?.spreadsheetTitle || 'VGGC13th_転記キュー',
      circles,
    };
  }

  /**
   * 決定 JSON 配列を生成する。
   * 形式: { space, 転記側品目名, decision, corrected（手修正時のみ）, note }
   */
  function buildDecisionExport(circles, decisionsMap) {
    const out = [];
    for (const circle of circles || []) {
      for (const item of circle.items || []) {
        const state = decisionsMap[item._itemKey];
        if (!state || !state.decision) continue;
        const entry = {
          space: circle.space,
          転記側品目名: item['品目名'] || '',
          decision: state.decision,
          note: state.note || '',
        };
        if (state.decision === '手修正') {
          entry.corrected = {
            品目名: state.corrected?.品目名 ?? item['品目名'] ?? '',
            価格: state.corrected?.価格 ?? item['価格'] ?? '',
            characters: state.corrected?.characters ?? item['characters'] ?? '',
            goods_types: state.corrected?.goods_types ?? item['goods_types'] ?? '',
            units: state.corrected?.units ?? item['units'] ?? '',
            attributes: state.corrected?.attributes ?? item['attributes'] ?? '',
          };
        }
        out.push(entry);
      }
    }
    return out;
  }

  const api = {
    parseDriveFileIds,
    matchCircleImages,
    sheetToObjects,
    detectFieldDiffs,
    isItemNeedsAdjudication,
    buildAdjudicationDataset,
    buildDecisionExport,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.AdjudicationCore = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
