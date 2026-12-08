/**
 * 買い物リストのローカル vs クラウド同期判定ユーティリティ (H2 消失対策)
 */

function toTimestampMs(isoOrDate) {
  if (!isoOrDate) return 0;
  const ms = Date.parse(isoOrDate);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * loadCloudList 時にローカル・クラウドのどちらを採用するか決定する。
 *
 * @param {object} params
 * @param {object} params.localData
 * @param {string|null} params.localUpdatedAt
 * @param {object} params.cloudData
 * @param {string|null} params.cloudUpdatedAt
 * @param {(data: object) => boolean} params.isListDataEmpty
 * @returns {'push_local' | 'use_cloud'}
 */
export function resolveShoppingListSync({
  localData,
  localUpdatedAt,
  cloudData,
  cloudUpdatedAt,
  isListDataEmpty,
}) {
  const localHasData = !isListDataEmpty(localData);
  const cloudIsEmpty = isListDataEmpty(cloudData);
  const localTs = toTimestampMs(localUpdatedAt);
  const cloudTs = toTimestampMs(cloudUpdatedAt);

  // クラウドが空でローカルにデータがある場合はローカルを優先してクラウドへ保存
  if (cloudIsEmpty && localHasData) {
    return 'push_local';
  }

  // ローカルが空（初回ログインなど）でも、明示的にローカル削除が新しい場合を除きクラウドを採用
  if (!localHasData) {
    if (localTs > 0 && cloudTs > 0 && localTs > cloudTs) {
      return 'push_local';
    }
    return 'use_cloud';
  }

  // 両方非空の場合は更新時刻の新旧で判定（新しい方を採用）
  if (localTs > cloudTs) {
    return 'push_local';
  }
  return 'use_cloud';
}

/**
 * onAuthStateChange でクラウド同期を実行すべきイベントか判定する。
 * TOKEN_REFRESHED 等のバックグラウンドトークン更新では不要な再読込を行わない。
 */
export function shouldSyncOnAuthEvent(event) {
  return event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'USER_UPDATED';
}
