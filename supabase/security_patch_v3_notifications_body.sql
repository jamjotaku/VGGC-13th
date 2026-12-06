-- ==============================================================================
-- VGGC 13th: セキュリティ修正 第4便 マイグレーション SQL (H1: notifications 列統一 & RLS 厳格化)
-- 目的:
--   1. 本番 notifications テーブルの content 列を body 列へ安全に移行（既存本文保持）
--   2. コードで使用している category / link_url / updated_at を補完し type CHECK 制約を更新
--   3. 緩い書き込みポリシーが残っていれば除去し public.is_admin_user() へ統一
-- Supabase Dashboard の SQL Editor で実行してください。
-- ==============================================================================

DO $$
BEGIN
  -- 1. body 列がまだ無ければ追加
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'body'
  ) THEN
    ALTER TABLE public.notifications ADD COLUMN body text;
  END IF;

  -- 2. 旧 content 列が存在する場合は body へデータ移行してから content 列を削除
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'content'
  ) THEN
    UPDATE public.notifications
    SET body = coalesce(body, content, '')
    WHERE body IS NULL;

    ALTER TABLE public.notifications DROP COLUMN content;
  END IF;

  UPDATE public.notifications SET body = '' WHERE body IS NULL;
  ALTER TABLE public.notifications ALTER COLUMN body SET NOT NULL;
END $$;

-- 3. コードで使用している列の補完（expires_at はコード未使用のため追加しない）
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'announcement',
  ADD COLUMN IF NOT EXISTS link_url text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 4. type CHECK 制約をアプリ利用値に合わせて更新
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('info', 'success', 'warning', 'urgent', 'feature', 'update', 'official'));

-- 5. RLS ポリシー統一（旧 notifications.sql / init_vggc13th.sql 由来の緩いポリシーを除去）
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "notifications_select_policy" ON public.notifications;
DROP POLICY IF EXISTS "notifications_insert_policy" ON public.notifications;
DROP POLICY IF EXISTS "notifications_update_policy" ON public.notifications;
DROP POLICY IF EXISTS "notifications_delete_policy" ON public.notifications;

DROP POLICY IF EXISTS "Public notifications are viewable by everyone" ON public.notifications;
CREATE POLICY "Public notifications are viewable by everyone"
  ON public.notifications
  FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Authenticated users can insert notifications" ON public.notifications;
CREATE POLICY "Authenticated users can insert notifications"
  ON public.notifications
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin_user());

DROP POLICY IF EXISTS "Authenticated users can update notifications" ON public.notifications;
CREATE POLICY "Authenticated users can update notifications"
  ON public.notifications
  FOR UPDATE
  TO authenticated
  USING (public.is_admin_user())
  WITH CHECK (public.is_admin_user());

DROP POLICY IF EXISTS "Authenticated users can delete notifications" ON public.notifications;
CREATE POLICY "Authenticated users can delete notifications"
  ON public.notifications
  FOR DELETE
  TO authenticated
  USING (public.is_admin_user());
