param(
  [Parameter(Mandatory=$true)][string]$ResultsJson,
  [string]$WorkDir = "tmp_reconcile"
)
$ErrorActionPreference = "Stop"
$SPREADSHEET_ID = "1F0k0vAMxXQQyVkBTlfB3lUsZB1av_vewlA8S8hMRBQg"
New-Item -ItemType Directory -Force -Path $WorkDir | Out-Null

$headerPath = Join-Path $WorkDir "items_header.json"
$spacesPath = Join-Path $WorkDir "items_spaces.json"
$batchPath  = Join-Path $WorkDir "reconcile_batch.json"

gsheets readonly read $SPREADSHEET_ID "商品明細!A1:Q1" --json | Set-Content -Encoding UTF8 $headerPath
gsheets readonly read $SPREADSHEET_ID "商品明細!A1:A3000" --json | Set-Content -Encoding UTF8 $spacesPath

node scripts/reconcile/write_reconcile_results.mjs --input $ResultsJson --header-json $headerPath --spaces-json $spacesPath --out-batch $batchPath
gsheets mutate raw-batch $SPREADSHEET_ID -f $batchPath
