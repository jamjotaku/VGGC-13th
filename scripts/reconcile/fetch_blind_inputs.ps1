param(
  [string]$Spaces = "",
  [string]$WorkDir = "tmp_reconcile"
)
$ErrorActionPreference = "Stop"
$SPREADSHEET_ID = "1F0k0vAMxXQQyVkBTlfB3lUsZB1av_vewlA8S8hMRBQg"
$imagesDir = Join-Path $WorkDir "images"
New-Item -ItemType Directory -Force -Path $imagesDir | Out-Null

# 転記列(B〜I)は一切読み取らず、サークル一覧・A列・K〜N列・マスタ_語彙・運用ルールのみ取得
$circlesPath = Join-Path $WorkDir "circles.json"
$spacesPath  = Join-Path $WorkDir "items_spaces.json"
$reconPath   = Join-Path $WorkDir "items_recon.json"
$vocabPath   = Join-Path $WorkDir "vocab.json"
$rulesPath   = Join-Path $WorkDir "rules.json"

gsheets readonly read $SPREADSHEET_ID "サークル一覧!A1:I500" --json | Set-Content -Encoding UTF8 $circlesPath
gsheets readonly read $SPREADSHEET_ID "商品明細!A1:A3000" --json | Set-Content -Encoding UTF8 $spacesPath
gsheets readonly read $SPREADSHEET_ID "商品明細!K1:N3000" --json | Set-Content -Encoding UTF8 $reconPath
gsheets readonly read $SPREADSHEET_ID "マスタ_語彙!A1:E100" --json | Set-Content -Encoding UTF8 $vocabPath
gsheets readonly read $SPREADSHEET_ID "運用ルール!A1:D50" --json | Set-Content -Encoding UTF8 $rulesPath

# Drive 画像のダウンロードリストを Node で抽出
$dlListPath = Join-Path $WorkDir "download_list.json"
node -e "
const fs = require('fs');
const readArr = (p) => { const d = JSON.parse(fs.readFileSync(p, 'utf8')); return Array.isArray(d) ? d : (d.values || d.rows || (d.data && d.data.values) || []); };
const circles = readArr(process.argv[1]);
const spaces = readArr(process.argv[2]);
const recon = readArr(process.argv[3]);
const filter = process.argv[4] ? process.argv[4].split(',').map(s=>s.trim()).filter(Boolean) : null;
const h = circles[0] || [];
const iSpace = h.indexOf('配置'), iDrive = h.indexOf('画像退避先(Drive)'), iStatus = h.indexOf('ステータス');
const rowMap = new Map();
for (let r = 1; r < spaces.length; r++) {
  const sp = String(spaces[r]?.[0] ?? '').trim();
  if (!sp) continue;
  const hasRecon = (recon[r] || []).some(v => String(v ?? '').trim() !== '');
  if (!rowMap.has(sp)) rowMap.set(sp, []);
  rowMap.get(sp).push({ row: r + 1, hasRecon });
}
const out = [];
for (let r = 1; r < circles.length; r++) {
  const row = circles[r] || [];
  const sp = String(row[iSpace] ?? '').trim();
  if (!sp) continue;
  if (filter && !filter.includes(sp)) continue;
  if (!filter) {
    if (String(row[iStatus] ?? '').trim() !== '転記済み') continue;
    const meta = rowMap.get(sp) || [];
    if (meta.length > 0 && meta.every(m => m.hasRecon)) continue;
  }
  const ids = [];
  const rx = /(?:\/file\/d\/|[?&]id=)([a-zA-Z0-9_-]{10,})/g;
  let m;
  while ((m = rx.exec(String(row[iDrive] ?? ''))) !== null) if (!ids.includes(m[1])) ids.push(m[1]);
  ids.forEach((id, idx) => out.push({ space: sp, idx: idx + 1, id }));
}
fs.writeFileSync(process.argv[5], JSON.stringify(out, null, 2), 'utf8');
" $circlesPath $spacesPath $reconPath $Spaces $dlListPath

$dlItems = Get-Content -Raw -Encoding UTF8 $dlListPath | ConvertFrom-Json
foreach ($item in $dlItems) {
  $safeSpace = $item.space -replace '[^a-zA-Z0-9_-]', '_'
  $tmpFile = Join-Path $imagesDir "${safeSpace}_$($item.idx).tmp"
  gdrive readonly download $item.id --out $tmpFile
}

# マジックバイトで拡張子付与 & blind_manifest.json 生成
node -e "
const fs = require('fs'), path = require('path');
const dir = process.argv[1];
for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.tmp')) continue;
  const p = path.join(dir, f), b = fs.readFileSync(p);
  let ext = '.bin';
  if (b[0]===0xff && b[1]===0xd8 && b[2]===0xff) ext = '.jpg';
  else if (b[0]===0x89 && b[1]===0x50 && b[2]===0x4e && b[3]===0x47) ext = '.png';
  else if (b.subarray(0,4).toString('ascii')==='RIFF' && b.subarray(8,12).toString('ascii')==='WEBP') ext = '.webp';
  const dst = p.replace(/\.tmp$/, ext);
  if (fs.existsSync(dst)) fs.unlinkSync(dst);
  fs.renameSync(p, dst);
}
" $imagesDir
Write-Host "Blind fetch completed in $WorkDir"
