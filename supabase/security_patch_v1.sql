-- ==============================================================================
-- VGGC 13th: セキュリティ修正 第1便 マイグレーション SQL (冪等)
-- 対象:
--   1. C2: circle_register_states / circle_register_events / get_my_circle_demand_stats の
--          LIKE 'jamj__otaku@%' 例外を public.is_admin_user() へ置換
--   2. SECURITY DEFINER RPC (全11固有関数 / 12定義) からの anon 実行権限剥奪
--   3. public.normalize_x_handle(text) へ SET search_path = public 追加
-- 前提: supabase/admin_permissions.sql が本番適用済みであること (is_admin_user() 存在)
-- Supabase Dashboard の SQL Editor で実行してください。
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. C2: 簡易POSレジ v2 の管理者例外判定を is_admin_user() へ厳格化
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Circle members can manage register states" ON public.circle_register_states;
CREATE POLICY "Circle members can manage register states"
  ON public.circle_register_states
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.circle_memberships m
      WHERE m.user_id = auth.uid()
        AND m.circle_id = circle_register_states.circle_id
        AND m.revoked_at IS NULL
    )
    OR public.is_admin_user()
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.circle_memberships m
      WHERE m.user_id = auth.uid()
        AND m.circle_id = circle_register_states.circle_id
        AND m.revoked_at IS NULL
    )
    OR public.is_admin_user()
  );

DROP POLICY IF EXISTS "Circle members can read register events" ON public.circle_register_events;
CREATE POLICY "Circle members can read register events"
  ON public.circle_register_events
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.circle_memberships m
      WHERE m.user_id = auth.uid()
        AND m.circle_id = circle_register_events.circle_id
        AND m.revoked_at IS NULL
    )
    OR public.is_admin_user()
  );

DROP POLICY IF EXISTS "Circle members can insert own register events" ON public.circle_register_events;
CREATE POLICY "Circle members can insert own register events"
  ON public.circle_register_events
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND (
      EXISTS (
        SELECT 1 FROM public.circle_memberships m
        WHERE m.user_id = auth.uid()
          AND m.circle_id = circle_register_events.circle_id
          AND m.revoked_at IS NULL
      )
      OR public.is_admin_user()
    )
  );

CREATE OR REPLACE FUNCTION public.get_my_circle_demand_stats(p_circle_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_allowed boolean := false;
  v_total integer := 0;
  v_s integer := 0;
  v_a integer := 0;
  v_b integer := 0;
  v_none integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTHENTICATION_REQUIRED';
  END IF;

  SELECT (
    EXISTS (
      SELECT 1 FROM public.circle_memberships m
      WHERE m.user_id = v_uid
        AND m.circle_id = p_circle_id
        AND m.revoked_at IS NULL
    )
    OR public.is_admin_user()
  ) INTO v_allowed;

  IF NOT v_allowed THEN
    RETURN jsonb_build_object('ok', false, 'error', 'PERMISSION_DENIED');
  END IF;

  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE coalesce(list_data -> p_circle_id ->> 'priority', '') = 'S')::integer,
    count(*) FILTER (WHERE coalesce(list_data -> p_circle_id ->> 'priority', '') = 'A')::integer,
    count(*) FILTER (WHERE coalesce(list_data -> p_circle_id ->> 'priority', '') = 'B')::integer,
    count(*) FILTER (WHERE coalesce(list_data -> p_circle_id ->> 'priority', '') = '')::integer
  INTO v_total, v_s, v_a, v_b, v_none
  FROM public.shopping_lists
  WHERE list_data ? p_circle_id;

  RETURN jsonb_build_object(
    'ok', true,
    'circle_id', p_circle_id,
    'total_lists', v_total,
    'priority_breakdown', jsonb_build_object(
      'S', v_s,
      'A', v_a,
      'B', v_b,
      'none', v_none
    ),
    'fetched_at', now()
  );
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. public.normalize_x_handle に SET search_path = public を追加
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_x_handle(raw text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT lower(
    regexp_replace(
      regexp_replace(
        coalesce(trim(raw), ''),
        '^https?://(www\.)?(twitter\.com|x\.com)/', '', 'i'
      ),
      '^@+|\?.*$|/.*$', '', 'g'
    )
  );
$$;

-- ------------------------------------------------------------------------------
-- 3. SECURITY DEFINER RPC (全11固有関数 / 12定義) から anon / PUBLIC 実行権限を剥奪
--    ※ authenticated ロールにのみ EXECUTE を許可し、関数内の auth.uid() 確認も維持
-- ------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.is_admin_user() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin_user() TO authenticated;

REVOKE ALL ON FUNCTION public.resolve_circle_auth_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_circle_auth_request(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_create_circle_invite_code(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_create_circle_invite_code(text, text, integer) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_reassign_circle_membership(text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reassign_circle_membership(text, text, text, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.verify_circle_owner_by_x(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_circle_owner_by_x(text) TO authenticated;

REVOKE ALL ON FUNCTION public.create_staff_invite_code(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_staff_invite_code(text, integer) TO authenticated;

REVOKE ALL ON FUNCTION public.redeem_staff_invite_code(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_staff_invite_code(text) TO authenticated;

REVOKE ALL ON FUNCTION public.revoke_my_circle_membership(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_my_circle_membership(text) TO authenticated;

REVOKE ALL ON FUNCTION public.submit_circle_auth_request(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_circle_auth_request(text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_my_circle_members(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_circle_members(text) TO authenticated;

REVOKE ALL ON FUNCTION public.owner_revoke_staff_membership(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owner_revoke_staff_membership(text, uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.get_my_circle_demand_stats(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_circle_demand_stats(text) TO authenticated;
