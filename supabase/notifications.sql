-- ==============================================================================
-- VGGC 13th: 通知 (notifications) RLS 補完スクリプト
-- ※ テーブル正定義は supabase/init_vggc13th.sql へ統合済み（二重定義解消）
-- ※ 既存の本番環境（content 列）からの移行は supabase/security_patch_v3_notifications_body.sql を使用してください。
-- ※ 再実行しても管理者以外が書き込める緩いポリシーに戻らないよう is_admin_user() で統一しています。
-- ==============================================================================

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
