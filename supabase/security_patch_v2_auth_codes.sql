-- ==============================================================================
-- VGGC 13th: セキュリティ修正 第2便 マイグレーション SQL (C1: 確認コードのサーバー発行化)
-- 目的:
--   api/verify-x-post.js がクライアント送信の expectedCode を信用する脆弱性 (C1) を解消し、
--   サーバー発行・ユーザーID＋有効期限付きDB保存・検証時照合・ワンタイム無効化を実現する。
-- 保存先テーブル: public.circle_auth_verify_codes
-- RLS方針: クライアント直接アクセスは全拒否（ポリシーなし）。Service Role Key 経由のみ操作。
-- Supabase Dashboard の SQL Editor で実行してください。
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.circle_auth_verify_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  circle_id text NOT NULL,
  verify_code text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_circle_auth_verify_codes_lookup
  ON public.circle_auth_verify_codes (user_id, circle_id, used_at, expires_at DESC);

ALTER TABLE public.circle_auth_verify_codes ENABLE ROW LEVEL SECURITY;

-- 明示的に anon / authenticated からの直接権限を剥奪（API サーバーの service_role のみ操作）
REVOKE ALL ON TABLE public.circle_auth_verify_codes FROM PUBLIC, anon, authenticated;
