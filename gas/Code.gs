/**
 * VGGC13th_転記キュー 自動機械検証・状況集計・バックアップ GAS (v1)
 *
 * 対象スプレッドシート: VGGC13th_転記キュー（コンテナバインドスクリプトとして設置）
 * 機能:
 *   1. 機械検証: 商品明細の goods_types / attributes / units を「マスタ_語彙」と照合し、
 *      異常価格・必須欠けと合わせて「機械検証(GAS)」列へ書き込む（問題なければ "OK"）。
 *   2. 状況集計: サークル一覧のステータス別件数と商品明細の行数を集計し、「監視」シートへ日時つきで追記。
 *   3. バックアップ: 転記キューの3シート分を JSON 形式で Google Drive フォルダへ保存。
 *
 * 注意:
 *   - v1 では characters の辞書チェックは実施しない（マスタ未整備のため v2 候補）。
 *   - 既存シート（サークル一覧 / 商品明細 / マスタ_語彙）の構成・列・書式は変更しない。
 *   - 外部ネットワーク送信（UrlFetchApp 等）は一切行わない。
 */

// ============================================================================
// 設定定数（設置時に必ず設定してください）
// ============================================================================

/**
 * バックアップ JSON の保存先 Google Drive フォルダ ID。
 * Drive でフォルダを開いたときの URL `https://drive.google.com/drive/folders/<ここ>` を設定する。
 */
const BACKUP_FOLDER_ID = 'REPLACE_WITH_DRIVE_FOLDER_ID';

/**
 * コンテナバインドではなくスタンドアロン GAS として動かす場合のみ指定（通常は空文字で可）。
 */
const TARGET_SPREADSHEET_ID = '';

// シート名定義
const SHEET_CIRCLES = 'サークル一覧';
const SHEET_ITEMS = '商品明細';
const SHEET_VOCAB = 'マスタ_語彙';
const SHEET_MONITOR = '監視';

// 異常価格の閾値
const MAX_VALID_PRICE = 100000;
const FREE_DISTRIBUTION_ATTR = '無料配布';

// ============================================================================
// トリガー設定（設置時に setup() を 1 回だけ手動実行する）
// ============================================================================

/**
 * 時間主導型トリガーを作成する初期セットアップ関数。
 * 既存の本スクリプト用トリガーを削除してから再作成するため、再実行しても重複しない。
 * - runHourlyValidateAndMonitor: 1時間ごと
 * - runDailyBackup: 1日1回（午前4時台）
 */
function setup() {
  removeTriggers();

  ScriptApp.newTrigger('runHourlyValidateAndMonitor')
    .timeBased()
    .everyHours(1)
    .create();

  ScriptApp.newTrigger('runDailyBackup')
    .timeBased()
    .everyDays(1)
    .atHour(4)
    .create();

  Logger.log('setup完了: 時間主導型トリガー（1時間ごと検証+集計 / 毎日4時台バックアップ）を作成しました。');
}

/**
 * 本スクリプトが登録したトリガーを削除する。
 */
function removeTriggers() {
  const targetHandlers = {
    runHourlyValidateAndMonitor: true,
    runDailyBackup: true,
  };
  const triggers = ScriptApp.getProjectTriggers();
  for (let i = 0; i < triggers.length; i++) {
    const fnName = triggers[i].getHandlerFunction();
    if (targetHandlers[fnName]) {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
}

// ============================================================================
// エントリポイント（トリガー／手動実行用）
// ============================================================================

/**
 * 1時間ごとの定期実行用：機械検証 ＋ 状況集計
 */
function runHourlyValidateAndMonitor() {
  const summary = validateItems();
  recordMonitorSummary(summary);
}

/**
 * 1日1回の定期実行用：3シートの JSON バックアップ
 */
function runDailyBackup() {
  backupSheetsToDrive();
}

// ============================================================================
// 機能1: 機械検証（「商品明細」シート -> 「機械検証(GAS)」列）
// ============================================================================

/**
 * 「商品明細」シートの全データ行を検証し、「機械検証(GAS)」列のみを更新する。
 * @return {{ totalItems: number, okCount: number, errorCount: number }} 集計用サマリ
 */
function validateItems() {
  const ss = getTargetSpreadsheet_();
  const itemSheet = ss.getSheetByName(SHEET_ITEMS);
  const vocabSheet = ss.getSheetByName(SHEET_VOCAB);
  if (!itemSheet) {
    throw new Error('シートが見つかりません: ' + SHEET_ITEMS);
  }
  if (!vocabSheet) {
    throw new Error('シートが見つかりません: ' + SHEET_VOCAB);
  }

  const vocab = loadVocabularyMaster_(vocabSheet);
  const lastRow = itemSheet.getLastRow();
  const lastCol = itemSheet.getLastColumn();
  if (lastRow <= 1 || lastCol === 0) {
    return { totalItems: 0, okCount: 0, errorCount: 0 };
  }

  const headers = itemSheet.getRange(1, 1, 1, lastCol).getValues()[0].map(toTrimmedString_);
  const colIdx = {
    itemName: findColumnIndex_(headers, '品目名'),
    price: findColumnIndex_(headers, '価格'),
    units: findColumnIndex_(headers, 'units'),
    goodsTypes: findColumnIndex_(headers, 'goods_types'),
    attributes: findColumnIndex_(headers, 'attributes'),
    verifyGas: findColumnIndex_(headers, '機械検証(GAS)'),
  };

  const numDataRows = lastRow - 1;
  const rows = itemSheet.getRange(2, 1, numDataRows, lastCol).getValues();
  const outputValues = [];

  let totalItems = 0;
  let okCount = 0;
  let errorCount = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (isCompletelyEmptyRow_(row)) {
      outputValues.push(['']);
      continue;
    }

    totalItems++;
    const resultText = validateSingleItemRow_(row, colIdx, vocab);
    if (resultText === 'OK') {
      okCount++;
    } else {
      errorCount++;
    }
    outputValues.push([resultText]);
  }

  // 「機械検証(GAS)」列の値のみを更新（他列や書式は一切変更しない）
  itemSheet.getRange(2, colIdx.verifyGas + 1, numDataRows, 1).setValues(outputValues);

  Logger.log('機械検証完了: 対象=' + totalItems + '件, OK=' + okCount + '件, 指摘=' + errorCount + '件');
  return { totalItems: totalItems, okCount: okCount, errorCount: errorCount };
}

/**
 * 1行分の商品明細を検証して結果文字列を返す（問題なしなら "OK"）。
 * @param {Array<*>} row
 * @param {Object<string, number>} colIdx
 * @param {{ goodsTypes: Object, attributes: Object, units: Object, unitAliases: Object }} vocab
 * @return {string}
 */
function validateSingleItemRow_(row, colIdx, vocab) {
  const issues = [];

  // 1. 必須欠けチェック（品目名・価格）
  const itemName = toTrimmedString_(row[colIdx.itemName]);
  const rawPrice = row[colIdx.price];
  const priceStr = toTrimmedString_(rawPrice);

  if (itemName === '') {
    issues.push('必須欠け: 品目名が空');
  }
  if (priceStr === '') {
    issues.push('必須欠け: 価格が空');
  }

  // 2. タグのパースと語彙チェック（goods_types / attributes / units）
  const goodsTypes = parseTagList_(row[colIdx.goodsTypes]);
  const attributes = parseTagList_(row[colIdx.attributes]);
  const units = parseTagList_(row[colIdx.units]);

  const unknownGoods = [];
  for (let i = 0; i < goodsTypes.length; i++) {
    if (!vocab.goodsTypes[goodsTypes[i]]) {
      unknownGoods.push(goodsTypes[i]);
    }
  }
  if (unknownGoods.length > 0) {
    issues.push('辞書外(goods_types): ' + unknownGoods.join(', '));
  }

  const unknownAttrs = [];
  for (let i = 0; i < attributes.length; i++) {
    if (!vocab.attributes[attributes[i]]) {
      unknownAttrs.push(attributes[i]);
    }
  }
  if (unknownAttrs.length > 0) {
    issues.push('辞書外(attributes): ' + unknownAttrs.join(', '));
  }

  const unknownUnits = [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (!vocab.units[u]) {
      if (vocab.unitAliases[u]) {
        unknownUnits.push(u + '→正規名:' + vocab.unitAliases[u]);
      } else {
        unknownUnits.push(u);
      }
    }
  }
  if (unknownUnits.length > 0) {
    issues.push('辞書外(units): ' + unknownUnits.join(', '));
  }

  // 3. 異常価格チェック（数値でない／0円なのに無料配布属性なし／100,000円超）
  if (priceStr !== '') {
    const parsedPrice = parseStrictNumber_(rawPrice);
    if (parsedPrice === null) {
      issues.push('異常価格: 数値でない(' + priceStr + ')');
    } else if (parsedPrice < 0) {
      issues.push('異常価格: 負の値(' + parsedPrice + ')');
    } else if (parsedPrice === 0 && attributes.indexOf(FREE_DISTRIBUTION_ATTR) === -1) {
      issues.push('異常価格: 0円だが無料配布属性なし');
    } else if (parsedPrice > MAX_VALID_PRICE) {
      issues.push('異常価格: ' + MAX_VALID_PRICE + '円超(' + parsedPrice + ')');
    }
  }

  return issues.length === 0 ? 'OK' : issues.join(' / ');
}

/**
 * 「マスタ_語彙」シートから統制語彙セットを読み込む。
 * @param {GoogleAppsScript.Spreadsheet.Sheet} vocabSheet
 * @return {{ goodsTypes: Object<string, boolean>, attributes: Object<string, boolean>, units: Object<string, boolean>, unitAliases: Object<string, string> }}
 */
function loadVocabularyMaster_(vocabSheet) {
  const lastRow = vocabSheet.getLastRow();
  const lastCol = vocabSheet.getLastColumn();
  const result = {
    goodsTypes: {},
    attributes: {},
    units: {},
    unitAliases: {},
  };
  if (lastRow <= 1 || lastCol === 0) {
    return result;
  }

  const headers = vocabSheet.getRange(1, 1, 1, lastCol).getValues()[0].map(toTrimmedString_);
  const idxGoods = findColumnIndex_(headers, 'グッズ種類');
  const idxAttr = findColumnIndex_(headers, '属性');
  const idxUnit = findColumnIndex_(headers, 'ユニット名');
  const idxAlias = headers.indexOf('ユニット別名');

  const rows = vocabSheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const g = toTrimmedString_(r[idxGoods]);
    const a = toTrimmedString_(r[idxAttr]);
    const u = toTrimmedString_(r[idxUnit]);
    const alias = idxAlias >= 0 ? toTrimmedString_(r[idxAlias]) : '';

    if (g !== '') result.goodsTypes[g] = true;
    if (a !== '') result.attributes[a] = true;
    if (u !== '') {
      result.units[u] = true;
      if (alias !== '') {
        const aliases = parseTagList_(alias);
        for (let j = 0; j < aliases.length; j++) {
          result.unitAliases[aliases[j]] = u;
        }
      }
    }
  }
  return result;
}

// ============================================================================
// 機能2: 状況集計（「監視」シートの新設・日時つき追記）
// ============================================================================

/**
 * サークル一覧のステータス別件数と商品明細の行数を集計し、「監視」シートへ追記する。
 * @param {{ totalItems: number, okCount: number, errorCount: number }=} validationSummary
 */
function recordMonitorSummary(validationSummary) {
  const ss = getTargetSpreadsheet_();
  const circleSheet = ss.getSheetByName(SHEET_CIRCLES);
  const itemSheet = ss.getSheetByName(SHEET_ITEMS);
  if (!circleSheet) {
    throw new Error('シートが見つかりません: ' + SHEET_CIRCLES);
  }
  if (!itemSheet) {
    throw new Error('シートが見つかりません: ' + SHEET_ITEMS);
  }

  // サークル一覧集計
  const circleLastRow = circleSheet.getLastRow();
  const circleLastCol = circleSheet.getLastColumn();
  let totalCircles = 0;
  const statusCounts = {};

  if (circleLastRow > 1 && circleLastCol > 0) {
    const circleHeaders = circleSheet.getRange(1, 1, 1, circleLastCol).getValues()[0].map(toTrimmedString_);
    const idxStatus = findColumnIndex_(circleHeaders, 'ステータス');
    const circleRows = circleSheet.getRange(2, 1, circleLastRow - 1, circleLastCol).getValues();

    for (let i = 0; i < circleRows.length; i++) {
      if (isCompletelyEmptyRow_(circleRows[i])) {
        continue;
      }
      totalCircles++;
      const status = toTrimmedString_(circleRows[i][idxStatus]) || '(未設定)';
      statusCounts[status] = (statusCounts[status] || 0) + 1;
    }
  }

  // 商品明細集計（引数があれば流用、単体実行時は再カウント）
  let itemTotal = 0;
  let itemOk = '';
  let itemError = '';
  if (validationSummary && typeof validationSummary.totalItems === 'number') {
    itemTotal = validationSummary.totalItems;
    itemOk = validationSummary.okCount;
    itemError = validationSummary.errorCount;
  } else {
    const itemLastRow = itemSheet.getLastRow();
    const itemLastCol = itemSheet.getLastColumn();
    if (itemLastRow > 1 && itemLastCol > 0) {
      const itemHeaders = itemSheet.getRange(1, 1, 1, itemLastCol).getValues()[0].map(toTrimmedString_);
      const idxVerify = findColumnIndex_(itemHeaders, '機械検証(GAS)');
      const itemRows = itemSheet.getRange(2, 1, itemLastRow - 1, itemLastCol).getValues();
      let ok = 0;
      let err = 0;
      for (let i = 0; i < itemRows.length; i++) {
        if (isCompletelyEmptyRow_(itemRows[i])) continue;
        itemTotal++;
        const v = toTrimmedString_(itemRows[i][idxVerify]);
        if (v === 'OK') ok++;
        else if (v !== '') err++;
      }
      itemOk = ok;
      itemError = err;
    }
  }

  const monitorSheet = getOrCreateMonitorSheet_(ss);
  const nowStr = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss');
  const statusBreakdown = formatStatusCounts_(statusCounts);

  monitorSheet.appendRow([
    nowStr,
    totalCircles,
    statusBreakdown,
    itemTotal,
    itemOk,
    itemError,
  ]);

  Logger.log('状況集計完了: ' + nowStr + ' サークル=' + totalCircles + ', 商品明細=' + itemTotal);
}

/**
 * 「監視」シートを取得する。存在しない場合は新設してヘッダー行を書き込む。
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} ss
 * @return {GoogleAppsScript.Spreadsheet.Sheet}
 */
function getOrCreateMonitorSheet_(ss) {
  let sheet = ss.getSheetByName(SHEET_MONITOR);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_MONITOR);
    sheet.appendRow([
      '集計日時(JST)',
      'サークル総数',
      'ステータス別件数',
      '商品明細行数',
      '機械検証OK件数',
      '機械検証指摘件数',
    ]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// ============================================================================
// 機能3: バックアップ（3シート分を JSON で Google Drive へ保存）
// ============================================================================

/**
 * 転記キューの3シート分（サークル一覧／商品明細／マスタ_語彙）を JSON 形式で
 * 指定の Google Drive フォルダへ保存する。
 * @return {string} 作成したファイル名
 */
function backupSheetsToDrive() {
  if (!BACKUP_FOLDER_ID || BACKUP_FOLDER_ID === 'REPLACE_WITH_DRIVE_FOLDER_ID') {
    throw new Error('BACKUP_FOLDER_ID が未設定です。Code.gs 先頭の定数に Drive フォルダ ID を設定してください。');
  }

  const ss = getTargetSpreadsheet_();
  const folder = DriveApp.getFolderById(BACKUP_FOLDER_ID);
  const targetSheetNames = [SHEET_CIRCLES, SHEET_ITEMS, SHEET_VOCAB];
  const sheetsPayload = {};

  for (let i = 0; i < targetSheetNames.length; i++) {
    const name = targetSheetNames[i];
    const sheet = ss.getSheetByName(name);
    if (!sheet) {
      throw new Error('バックアップ対象シートが見つかりません: ' + name);
    }
    sheetsPayload[name] = exportSheetAsObject_(sheet);
  }

  const now = new Date();
  const fileStamp = Utilities.formatDate(now, 'Asia/Tokyo', 'yyyyMMdd_HHmmss');
  const isoJst = Utilities.formatDate(now, 'Asia/Tokyo', "yyyy-MM-dd'T'HH:mm:ssXXX");
  const fileName = 'vggc13th_queue_backup_' + fileStamp + '.json';

  const payload = {
    exportedAt: isoJst,
    spreadsheetId: ss.getId(),
    spreadsheetTitle: ss.getName(),
    sheets: sheetsPayload,
  };

  const jsonText = JSON.stringify(payload, null, 2);
  folder.createFile(fileName, jsonText, MimeType.PLAIN_TEXT);

  Logger.log('バックアップ完了: ' + fileName + ' (フォルダID=' + BACKUP_FOLDER_ID + ')');
  return fileName;
}

/**
 * シート内容をヘッダー＋非空行配列としてエクスポートする。
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @return {{ headers: Array<string>, rows: Array<Array<*>> }}
 */
function exportSheetAsObject_(sheet) {
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow === 0 || lastCol === 0) {
    return { headers: [], rows: [] };
  }

  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values[0].map(toTrimmedString_);
  const rows = [];
  for (let i = 1; i < values.length; i++) {
    if (!isCompletelyEmptyRow_(values[i])) {
      rows.push(values[i]);
    }
  }
  return { headers: headers, rows: rows };
}

// ============================================================================
// 共通ヘルパー
// ============================================================================

/**
 * 対象スプレッドシートを取得する。
 * @return {GoogleAppsScript.Spreadsheet.Spreadsheet}
 */
function getTargetSpreadsheet_() {
  if (TARGET_SPREADSHEET_ID && TARGET_SPREADSHEET_ID.trim() !== '') {
    return SpreadsheetApp.openById(TARGET_SPREADSHEET_ID.trim());
  }
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new Error('アクティブなスプレッドシートが見つかりません。コンテナバインドとして設置するか TARGET_SPREADSHEET_ID を指定してください。');
  }
  return active;
}

/**
 * ヘッダー配列から対象列の 0-based インデックスを返す。見つからない場合はエラー。
 * @param {Array<string>} headers
 * @param {string} columnName
 * @return {number}
 */
function findColumnIndex_(headers, columnName) {
  const idx = headers.indexOf(columnName);
  if (idx === -1) {
    throw new Error('必要な列が見つかりません: ' + columnName);
  }
  return idx;
}

/**
 * セル値を前後トリム済み文字列にする。
 * @param {*} val
 * @return {string}
 */
function toTrimmedString_(val) {
  if (val === null || val === undefined) {
    return '';
  }
  return String(val).trim();
}

/**
 * 1行のすべてのセルが空かどうかを判定する。
 * @param {Array<*>} row
 * @return {boolean}
 */
function isCompletelyEmptyRow_(row) {
  for (let i = 0; i < row.length; i++) {
    if (toTrimmedString_(row[i]) !== '') {
      return false;
    }
  }
  return true;
}

/**
 * タグセル値（カンマ/読点/改行区切り、または JSON 配列文字列）を文字列配列へ変換する。
 * @param {*} raw
 * @return {Array<string>}
 */
function parseTagList_(raw) {
  const s = toTrimmedString_(raw);
  if (s === '') {
    return [];
  }

  if (s.charAt(0) === '[' && s.charAt(s.length - 1) === ']') {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) {
        const out = [];
        for (let i = 0; i < parsed.length; i++) {
          const item = toTrimmedString_(parsed[i]);
          if (item !== '') out.push(item);
        }
        return out;
      }
    } catch (e) {
      // JSON パース失敗時は通常の区切り分割へフォールバック
    }
  }

  const parts = s.split(/[,、，\r\n]+/);
  const list = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i].trim();
    if (p !== '') {
      list.push(p);
    }
  }
  return list;
}

/**
 * 厳格な数値変換。数値型または純粋な数値表記文字列のみを数値として返し、非数値は null。
 * @param {*} raw
 * @return {number|null}
 */
function parseStrictNumber_(raw) {
  if (typeof raw === 'number') {
    return isFinite(raw) ? raw : null;
  }
  const s = toTrimmedString_(raw);
  if (s === '') {
    return null;
  }
  if (!/^-?\d+(\.\d+)?$/.test(s)) {
    return null;
  }
  const num = Number(s);
  return isFinite(num) ? num : null;
}

/**
 * ステータス別件数マップを可読な文字列へ整形する。
 * @param {Object<string, number>} statusCounts
 * @return {string}
 */
function formatStatusCounts_(statusCounts) {
  const keys = Object.keys(statusCounts).sort();
  if (keys.length === 0) {
    return '(データなし)';
  }
  const parts = [];
  for (let i = 0; i < keys.length; i++) {
    parts.push(keys[i] + ': ' + statusCounts[keys[i]]);
  }
  return parts.join(', ');
}
