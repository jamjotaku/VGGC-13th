param(
  [string]$Spaces = "",
  [string]$WorkDir = "tmp_reconcile"
)
$ErrorActionPreference = "Stop"
$SPREADSHEET_ID = "1F0k0vAMxXQQyVkBTlfB3lUsZB1av_vewlA8S8hMRBQg"
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

$itemsPath = Join-Path $WorkDir "items_all.json"
$batchPath = Join-Path $WorkDir "diff_batch.json"

gsheets readonly read $SPREADSHEET_ID "商品明細!A1:Q3000" --json | Set-Content -Encoding UTF8 $itemsPath

if ($Spaces -ne "") {
  node scripts/reconcile/run_diff.mjs --spaces $Spaces --items-json $itemsPath --out-batch $batchPath
} else {
  node scripts/reconcile/run_diff.mjs --items-json $itemsPath --out-batch $batchPath
}

gsheets mutate raw-batch $SPREADSHEET_ID -f $batchPath
