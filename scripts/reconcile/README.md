# 転記キュー 照合レーン スクリプト群 (`scripts/reconcile/`)

VGGC13th_転記キュー（スプレッドシート ID: `1F0k0vAMxXQQyVkBTlfB3lUsZB1av_vewlA8S8hMRBQg`）に対する
**ブラインド独立抽出** と **機械的 Diff** を行うためのスクリプト群です。

## ファイル構成
- `common.mjs`: 共通 CLI ラッパー（`gsheets` / `gdrive`）・正規化・タグパース処理
- `fetch_blind_inputs.mjs`: ブラインド入力取得スクリプト（Drive 画像ダウンロード＋マスタ語彙＋運用ルール取得）
- `write_reconcile_results.mjs`: 照合結果書き込みスクリプト（`照合_*` 列 K〜N のみ更新）
- `run_diff.mjs`: 機械的 Diff スクリプト（転記列と照合列を比較し `Diff` 列 O のみ更新）

## ブラインド性の担保
`fetch_blind_inputs.mjs` は `商品明細` シートの **A列（配置）と K〜N列（照合列の空き確認）のみ** を読み取り、
転記列（B〜I列：品目名・価格・note・characters・units・goods_types・attributes・低確信フラグ）には一切アクセスしません。
判断材料として取得するのは Drive 画像、`マスタ_語彙` シート、および `運用ルール` シートのみです。

## 実行手順

1. **ブラインド入力の取得（画像＆語彙マスタ）**
   ```powershell
   node scripts/reconcile/fetch_blind_inputs.mjs --spaces H-31,E-21,E-07 --out tmp_reconcile
   ```
   - `tmp_reconcile/images/` に Drive 画像が保存され、`tmp_reconcile/blind_manifest.json` が生成されます。
   - ※ `--spaces` を省略すると、`ステータス === "転記済み"` かつ照合列が空のサークルを自動抽出します。

2. **画像からの独立抽出・照合列への書き込み**
   - 抽出した結果を JSON（`{ "H-31": [{ "itemName": "...", "price": 1500, "characters": ["..."], "goodsTypes": ["..."] }] }`）として保存し、以下を実行します：
   ```powershell
   node scripts/reconcile/write_reconcile_results.mjs --input tmp_reconcile/reconcile_results.json
   ```
   - `商品明細` の K〜N 列のみを更新します（他列・書式は変更しません）。

3. **機械的 Diff の実行**
   ```powershell
   node scripts/reconcile/run_diff.mjs --spaces H-31,E-21,E-07
   ```
   - 配置ごとに品目名の類似度・価格・種類で自動マッチングし、不一致や片側のみ存在する品目を `Diff` 列（O列）へ記録します（完全一致時は `"一致"`）。
