// api/verify-x-post.js
// Vercel Serverless Function: X (Twitter) 公開ポストの oEmbed API を用いた完全無料（0円）本人確認エンドポイント
// C1対策: 確認コードはサーバー側で暗号論的乱数により発行し、user_id・circle_id・有効期限付きで DB に保存。
//         検証時は DB の未使用コードと照合し、検証後はワンタイムで即座に無効化する。

import { randomBytes } from 'node:crypto';
import { normalizeXPostUrl, verifyOembedPayload, isXHandleMatchingCircle } from '../src/utils/circleAuth.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_TTL_MINUTES = 30;

function generateServerVerifyCode() {
  const bytes = randomBytes(8);
  let suffix = '';
  for (let i = 0; i < 8; i++) {
    suffix += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `VGGC13-${suffix}`;
}

function getSupabaseConfig() {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return { supabaseUrl, serviceRoleKey };
}

function serviceHeaders(serviceRoleKey, extra = {}) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    ...extra
  };
}

async function authenticateUser(supabaseUrl, serviceRoleKey, req) {
  const authHeader = req.headers.authorization || '';
  const jwt = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!jwt) {
    return { errorStatus: 401, error: 'AUTHENTICATION_REQUIRED', message: 'ログインが必要です。' };
  }
  const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: serviceHeaders(serviceRoleKey, { Authorization: `Bearer ${jwt}` })
  });
  if (!userRes.ok) {
    return { errorStatus: 401, error: 'INVALID_SESSION', message: 'ログインセッションが無効です。' };
  }
  const authUser = await userRes.json();
  return { authUser };
}

async function consumeVerifyCode(supabaseUrl, serviceRoleKey, codeId, nowIso) {
  const res = await fetch(
    `${supabaseUrl}/rest/v1/circle_auth_verify_codes?id=eq.${encodeURIComponent(codeId)}&used_at=is.null`,
    {
      method: 'PATCH',
      headers: serviceHeaders(serviceRoleKey, {
        'Content-Type': 'application/json',
        Prefer: 'return=representation'
      }),
      body: JSON.stringify({ used_at: nowIso })
    }
  );
  if (!res.ok) return false;
  const rows = await res.json();
  return Array.isArray(rows) && rows.length === 1;
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { supabaseUrl, serviceRoleKey } = getSupabaseConfig();

  // バックエンド設定・DB疎通ヘルスチェック（秘密鍵の値は一切返さない）
  if (req.method === 'GET') {
    const hasSupabaseUrl = Boolean(supabaseUrl);
    const hasServiceRoleKey = Boolean(serviceRoleKey);
    let dbMembershipsReady = false;
    let dbInviteCodesReady = false;
    let dbVerifyCodesReady = false;

    if (hasSupabaseUrl && hasServiceRoleKey) {
      try {
        const headers = serviceHeaders(serviceRoleKey);
        const [mRes, iRes, vRes] = await Promise.all([
          fetch(`${supabaseUrl}/rest/v1/circle_memberships?select=id&limit=1`, { headers }),
          fetch(`${supabaseUrl}/rest/v1/circle_invite_codes?select=id&limit=1`, { headers }),
          fetch(`${supabaseUrl}/rest/v1/circle_auth_verify_codes?select=id&limit=1`, { headers })
        ]);
        dbMembershipsReady = mRes.ok;
        dbInviteCodesReady = iRes.ok;
        dbVerifyCodesReady = vRes.ok;
      } catch (e) {}
    }

    return res.status(200).json({
      ok: true,
      hasSupabaseUrl,
      hasServiceRoleKey,
      dbMembershipsReady,
      dbInviteCodesReady,
      dbVerifyCodesReady,
      readyForPersistence:
        hasSupabaseUrl && hasServiceRoleKey && dbMembershipsReady && dbInviteCodesReady && dbVerifyCodesReady
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  try {
    if (!supabaseUrl || !serviceRoleKey) {
      return res.status(503).json({
        ok: false,
        error: 'SERVICE_NOT_CONFIGURED',
        message: 'サーバー側の確認コード発行設定が未完了です。運営へお問い合わせください。'
      });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const action = body.action || 'verify';
    const circleId = String(body.circleId || '').trim();

    const authResult = await authenticateUser(supabaseUrl, serviceRoleKey, req);
    if (authResult.error) {
      return res.status(authResult.errorStatus).json({
        ok: false,
        error: authResult.error,
        message: authResult.message
      });
    }
    const { authUser } = authResult;

    if (!circleId) {
      return res.status(400).json({
        ok: false,
        error: 'MISSING_CIRCLE_ID',
        message: '対象サークルを選択してください。'
      });
    }

    // --------------------------------------------------------------------------
    // モード1: 確認コードのサーバー発行 (action: 'issue')
    // --------------------------------------------------------------------------
    if (action === 'issue') {
      const now = new Date();
      const nowIso = now.toISOString();
      const expiresAtIso = new Date(now.getTime() + CODE_TTL_MINUTES * 60 * 1000).toISOString();
      const verifyCode = generateServerVerifyCode();

      // 既存の未使用コードを無効化してから新規発行
      await fetch(
        `${supabaseUrl}/rest/v1/circle_auth_verify_codes?user_id=eq.${encodeURIComponent(authUser.id)}&circle_id=eq.${encodeURIComponent(circleId)}&used_at=is.null`,
        {
          method: 'PATCH',
          headers: serviceHeaders(serviceRoleKey, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ used_at: nowIso })
        }
      );

      const insertRes = await fetch(`${supabaseUrl}/rest/v1/circle_auth_verify_codes`, {
        method: 'POST',
        headers: serviceHeaders(serviceRoleKey, {
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        }),
        body: JSON.stringify({
          user_id: authUser.id,
          circle_id: circleId,
          verify_code: verifyCode,
          expires_at: expiresAtIso
        })
      });

      if (!insertRes.ok) {
        const errText = await insertRes.text();
        return res.status(500).json({
          ok: false,
          error: 'CODE_ISSUE_FAILED',
          message: '確認コードの発行に失敗しました。',
          detail: errText
        });
      }

      return res.status(200).json({
        ok: true,
        verifyCode,
        expiresAt: expiresAtIso,
        ttlMinutes: CODE_TTL_MINUTES
      });
    }

    // --------------------------------------------------------------------------
    // モード2: ポストURL検証＋ワンタイム無効化 (action: 'verify')
    // --------------------------------------------------------------------------
    const normalizedUrl = normalizeXPostUrl(body.postUrl);
    if (!normalizedUrl) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_POST_URL',
        message: '有効な X (Twitter) のポストURL（例: https://x.com/user/status/123...）を入力してください。'
      });
    }

    const nowIso = new Date().toISOString();
    // 1. DB から有効かつ未使用のサーバー発行コードを取得（クライアント送信の expectedCode は信用しない）
    const codeRes = await fetch(
      `${supabaseUrl}/rest/v1/circle_auth_verify_codes?user_id=eq.${encodeURIComponent(authUser.id)}&circle_id=eq.${encodeURIComponent(circleId)}&used_at=is.null&expires_at=gt.${encodeURIComponent(nowIso)}&order=created_at.desc&limit=1`,
      { headers: serviceHeaders(serviceRoleKey) }
    );
    const codeRows = codeRes.ok ? await codeRes.json() : [];
    const dbCodeRow = Array.isArray(codeRows) ? codeRows[0] : null;

    if (!dbCodeRow || !dbCodeRow.verify_code) {
      return res.status(400).json({
        ok: false,
        error: 'VERIFY_CODE_EXPIRED_OR_MISSING',
        message: '有効な確認コードがありません（未発行または有効期限切れ）。確認コードを再発行してください。'
      });
    }

    // 2. 公式 oEmbed API（APIキー不要・0円）へ問い合わせ
    const oembedEndpoint = `https://publish.twitter.com/oembed?url=${encodeURIComponent(normalizedUrl)}&omit_script=true`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    let oembedRes;
    try {
      oembedRes = await fetch(oembedEndpoint, {
        method: 'GET',
        headers: { 'User-Agent': 'VGGC-13th-Verifier/1.0' },
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!oembedRes.ok) {
      return res.status(422).json({
        ok: false,
        error: 'OEMBED_FETCH_FAILED',
        status: oembedRes.status,
        message: 'ポストの公開情報を取得できませんでした。非公開（鍵）アカウント、削除済みポスト、または URL 誤りの可能性があります。'
      });
    }

    const oembedJson = await oembedRes.json();
    const check = verifyOembedPayload(oembedJson, dbCodeRow.verify_code, null);

    if (!check.ok) {
      return res.status(422).json({
        ok: false,
        error: check.error,
        authorHandle: check.authorHandle,
        postText: check.postText,
        message:
          check.error === 'VERIFY_CODE_NOT_FOUND'
            ? `ポスト本文に確認コード（${dbCodeRow.verify_code}）が見つかりませんでした。`
            : '投稿者アカウントを特定できませんでした。'
      });
    }

    // 3. サークルの登録済み X アカウントを取得して照合
    const circleRes = await fetch(
      `${supabaseUrl}/rest/v1/circle_info?circle_id=eq.${encodeURIComponent(circleId)}&select=circle_id,twitter_id,staff_twitter`,
      { headers: serviceHeaders(serviceRoleKey) }
    );
    const circleRows = circleRes.ok ? await circleRes.json() : [];
    const circleExtra = circleRows[0] || null;

    if (!circleExtra || !isXHandleMatchingCircle(circleExtra, check.authorHandle)) {
      return res.status(403).json({
        ok: false,
        error: 'X_HANDLE_MISMATCH',
        authorHandle: check.authorHandle,
        message: `投稿者 (@${check.authorHandle}) が、選択されたサークルの登録アカウントと一致しません。`
      });
    }

    // 4. 既存の別アクティブ owner がいる場合は先取り競合として自動保留（claim_conflict 起票）
    //    ※ 競合時は確認コードを消費しない（VO コード経路と対称にし、利用者の再発行負担を防ぐ）
    const conflictRes = await fetch(
      `${supabaseUrl}/rest/v1/circle_memberships?circle_id=eq.${encodeURIComponent(circleId)}&role=eq.owner&revoked_at=is.null&select=user_id`,
      { headers: serviceHeaders(serviceRoleKey) }
    );
    const existingOwners = conflictRes.ok ? await conflictRes.json() : [];
    const hasOtherOwner = existingOwners.some((row) => row.user_id !== authUser.id);
    if (hasOtherOwner) {
      const reqCode = `REQ-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      await fetch(`${supabaseUrl}/rest/v1/circle_auth_requests`, {
        method: 'POST',
        headers: serviceHeaders(serviceRoleKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          request_code: reqCode,
          user_id: authUser.id,
          circle_id: circleId,
          x_handle: check.authorHandle,
          note: `既存オーナーとの競合（ポストURL検証経由: ${normalizedUrl}）`,
          status: 'pending',
          request_kind: 'claim_conflict'
        })
      });
      return res.status(409).json({
        ok: false,
        error: 'OWNER_CONFLICT',
        requestCode: reqCode,
        authorHandle: check.authorHandle,
        message: `このサークルは既に別の代表アカウントで紐づけ済みのため自動確定を保留しました（受付番号: ${reqCode}）。運営側で確認・裁定します。`
      });
    }

    // 5. 紐づけ成立直前にワンタイム消費（同時リクエストによるコード再利用を防止）
    const consumed = await consumeVerifyCode(supabaseUrl, serviceRoleKey, dbCodeRow.id, nowIso);
    if (!consumed) {
      return res.status(409).json({
        ok: false,
        error: 'VERIFY_CODE_ALREADY_USED',
        message: 'この確認コードは既に使用済みです。新しい確認コードを発行してください。'
      });
    }

    // 6. circle_memberships へ owner / post_url として記録
    const upsertRes = await fetch(`${supabaseUrl}/rest/v1/circle_memberships?on_conflict=user_id,circle_id`, {
      method: 'POST',
      headers: serviceHeaders(serviceRoleKey, {
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=representation'
      }),
      body: JSON.stringify({
        user_id: authUser.id,
        circle_id: circleId,
        role: 'owner',
        auth_method: 'post_url',
        verified_x_handle: check.authorHandle,
        verified_at: nowIso,
        revoked_at: null,
        updated_at: nowIso
      })
    });

    if (!upsertRes.ok) {
      const errText = await upsertRes.text();
      return res.status(500).json({ ok: false, error: 'DB_UPSERT_FAILED', detail: errText });
    }

    return res.status(200).json({
      ok: true,
      mode: 'persisted',
      authorHandle: check.authorHandle,
      verifiedAt: nowIso,
      normalizedUrl
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: 'INTERNAL_ERROR',
      message: err?.message || '検証中に予期しないエラーが発生しました。'
    });
  }
}
