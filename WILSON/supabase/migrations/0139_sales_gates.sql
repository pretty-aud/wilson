-- =============================================================================
-- 0139_sales_gates.sql — the assistant, clients and Pipeline, step A: who may see sales data.
-- (Her answers of 2026-12-09: sales money is seen by the people who see the production budget today: an admin of the
--  project's own company, or that project's own manager. A company manager has no standing of their own.)
--
-- WHAT THIS CHANGES
-- -----------------
--   Functions only. No table, no policy, no existing function is touched.
--   §1  is_live_workspace_admin_or_manager(ws): the caller is an admin or a company manager of ws, by the LIVE
--       membership row (the shape of bins_caller_may_vet, 0104), never the token.
--   §2  can_access_project_deal(project) and can_access_project_notes(project): each is today's money rule,
--       can_access_project_money (0037, 0108), and nothing else, never NULL. Two names so that one can change later
--       without the other. The later steps' deal, payment and notes rules call these.
--   §3  can_open_pipeline(): an admin or company manager of the caller's company by the live row, or a person who holds
--       the manager seat on at least one live project of that company that they can see.
--   §4  project_access_verdict(project): one row of the caller's standing on a project, each column the answer of the
--       helper the rules themselves call. SECURITY INVOKER: "can open" is the caller's own projects_select. Its
--       can_write_items follows can_write_production_items (build 6's, a later file) once that function exists, and
--       can_write_project until then, so the later file adds its function and nobody restates this one.
--
-- One transaction, re-runnable, no enum. Suite 141_sales_gates.sql.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  v_name text;
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0139 refused: % does not bypass row security', current_user;
  END IF;
  IF to_regprocedure('public.can_access_project_money(uuid)') IS NULL
     OR to_regprocedure('public.passes_project_privacy(uuid)') IS NULL
     OR to_regprocedure('public.project_role_for(uuid)') IS NULL
     OR to_regprocedure('public.project_is_staffed(uuid)') IS NULL
     OR to_regprocedure('public.is_live_workspace_admin(uuid)') IS NULL
     OR to_regprocedure('public.has_active_membership(uuid)') IS NULL
     OR to_regprocedure('public.can_write_project(uuid)') IS NULL
     OR to_regprocedure('public.can_comment_project(uuid)') IS NULL
     OR to_regprocedure('public.can_manage_project_roster(uuid)') IS NULL THEN
    RAISE EXCEPTION '0139 refused: a helper it calls is missing (0013, 0037, 0082, 0093, 0108, 0110)';
  END IF;
  -- The money rule it repeats must be 0108's, with the privacy arm.
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.can_access_project_money(uuid)'::regprocedure)
       NOT LIKE '%passes_project_privacy%' THEN
    RAISE EXCEPTION '0139 refused: can_access_project_money is older than 0108 (no privacy arm)';
  END IF;
  -- A same-named function that this file did not make is never replaced.
  FOREACH v_name IN ARRAY ARRAY['is_live_workspace_admin_or_manager(uuid)', 'can_access_project_deal(uuid)',
                                 'can_access_project_notes(uuid)', 'can_open_pipeline()', 'project_access_verdict(uuid)'] LOOP
    IF to_regprocedure('public.' || v_name) IS NOT NULL
       AND COALESCE(obj_description(to_regprocedure('public.' || v_name), 'pg_proc'), '') NOT LIKE '0139:%' THEN
      RAISE EXCEPTION '0139 refused: public.% exists and this file did not make it', v_name;
    END IF;
  END LOOP;
END $$;

-- §1 Company managers and admins, by the live row ---------------------------------------
CREATE OR REPLACE FUNCTION public.is_live_workspace_admin_or_manager(ws uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT ws IS NOT NULL AND auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.workspace_members wm
     WHERE wm.workspace_id = ws
       AND wm.user_id = auth.uid()
       AND wm.is_active
       AND wm.app_role IN ('admin', 'manager')
  );
$$;

-- §2 The money rule, under two names ----------------------------------------------------
-- SECURITY INVOKER on purpose: each adds nothing to can_access_project_money (a definer, granted to authenticated)
-- but a NULL turned to false.
CREATE OR REPLACE FUNCTION public.can_access_project_deal(p_project uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT COALESCE(public.can_access_project_money(p_project), false);
$$;

CREATE OR REPLACE FUNCTION public.can_access_project_notes(p_project uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT COALESCE(public.can_access_project_money(p_project), false);
$$;

-- §3 Who may open the Pipeline -----------------------------------------------------------
-- A definer: it reads project_members and projects whatever the caller may read, and answers only about the caller.
-- Its project arm repeats ALL of projects_select's row test (live, the caller's company, an active member, the
-- privacy arm through passes_project_privacy), so a manager seat on a project the caller cannot see opens nothing.
CREATE OR REPLACE FUNCTION public.can_open_pipeline()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
           public.current_workspace_id() IS NOT NULL
       AND auth.uid() IS NOT NULL
       AND (
             public.is_live_workspace_admin_or_manager(public.current_workspace_id())
          OR (
               public.has_active_membership(public.current_workspace_id())
           AND EXISTS (
                 SELECT 1
                   FROM public.project_members pm
                   JOIN public.projects p ON p.id = pm.project_id
                  WHERE pm.user_id = auth.uid()
                    AND pm.project_role = 'manager'
                    AND p.workspace_id = public.current_workspace_id()
                    AND p.deleted_at IS NULL
                    AND p.personal_owner_id IS NULL
                    AND public.passes_project_privacy(p.id))
             )
           ),
         false);
$$;

-- §4 One row of the caller's standing on a project ----------------------------------------
-- SECURITY INVOKER: the SELECT on projects runs under the caller's own projects_select, so "can open" is the rule
-- itself, not a copy. Every other column is a helper the rules call. A project the caller cannot open answers one row
-- with can_open false and nothing else, whether it exists or not.
CREATE OR REPLACE FUNCTION public.project_access_verdict(p_project uuid)
RETURNS TABLE (
  project_id         uuid,
  company_role       text,
  seat               text,
  is_staffed         boolean,
  can_open           boolean,
  can_write          boolean,
  can_write_items    boolean,
  can_comment        boolean,
  can_manage_roster  boolean,
  can_access_money   boolean,
  can_access_deal    boolean,
  can_access_notes   boolean,
  is_private         boolean,
  is_creator         boolean,
  is_personal_space  boolean
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_ws    uuid := public.current_workspace_id();
  v_me    uuid := auth.uid();
  v_row   record;
  v_items boolean;
BEGIN
  SELECT p.is_private, p.created_by, p.personal_owner_id
    INTO v_row
    FROM public.projects p
   WHERE p.id = p_project;
  IF NOT FOUND OR v_me IS NULL OR v_ws IS NULL THEN
    RETURN QUERY SELECT p_project, NULL::text, NULL::text, false, false, false, false, false, false, false, false,
                        false, false, false, false;
    RETURN;
  END IF;
  -- The production items' write rule: build 6's function once it exists, the central write rule until then.
  IF to_regprocedure('public.can_write_production_items(uuid)') IS NOT NULL THEN
    EXECUTE 'SELECT public.can_write_production_items($1)' INTO v_items USING p_project;
  ELSE
    v_items := public.can_write_project(p_project);
  END IF;
  RETURN QUERY SELECT
    p_project,
    CASE WHEN public.is_live_workspace_admin(v_ws) THEN 'admin'
         WHEN public.is_live_workspace_admin_or_manager(v_ws) THEN 'manager'
         WHEN public.has_active_membership(v_ws) THEN 'user'
    END,
    public.project_role_for(p_project),
    COALESCE(public.project_is_staffed(p_project), false),
    true,
    COALESCE(public.can_write_project(p_project), false),
    COALESCE(v_items, false),
    COALESCE(public.can_comment_project(p_project), false),
    COALESCE(public.can_manage_project_roster(p_project), false),
    COALESCE(public.can_access_project_money(p_project), false),
    public.can_access_project_deal(p_project),
    public.can_access_project_notes(p_project),
    COALESCE(v_row.is_private, false),
    COALESCE(v_row.created_by = v_me, false),
    v_row.personal_owner_id IS NOT NULL;
END;
$$;

-- §5 Grants (PUBLIC named: the default privileges revoke from anon only, 0033) --------------
REVOKE EXECUTE ON FUNCTION public.is_live_workspace_admin_or_manager(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.can_access_project_deal(uuid)            FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.can_access_project_notes(uuid)           FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.can_open_pipeline()                      FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.project_access_verdict(uuid)             FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.is_live_workspace_admin_or_manager(uuid) TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.can_access_project_deal(uuid)            TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.can_access_project_notes(uuid)           TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.can_open_pipeline()                      TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.project_access_verdict(uuid)             TO authenticated, service_role;

COMMENT ON FUNCTION public.is_live_workspace_admin_or_manager(uuid) IS
  '0139: true when the CALLER has a live, active workspace_members row in ws as admin or manager: the row, never the '
  'token, so a demoted person stops at once. SECURITY DEFINER; answers only about the caller.';
COMMENT ON FUNCTION public.can_access_project_deal(uuid) IS
  '0139: the money rule for sales data (her answer of 2026-12-09, "Today''s budget rule"): exactly '
  'can_access_project_money, never NULL. Guards project_deals, project_payments, project_next_steps and the writes of '
  'project_links and a project''s slack_channel_links; asked by the guard on projects.client_id and sales_stage.';
COMMENT ON FUNCTION public.can_access_project_notes(uuid) IS
  '0139: the rule for a project''s shared notes and AI memory: today exactly can_access_project_money, never NULL. Its '
  'own name so that it can change without the money rule.';
COMMENT ON FUNCTION public.can_open_pipeline() IS
  '0139: who may open the Pipeline: a live admin or company manager of the caller''s company, or the holder of a manager '
  'seat on a live project of it that they can see (projects_select''s row test, privacy arm included). What the tab '
  'lists is decided by each table''s own rule.';
COMMENT ON FUNCTION public.project_access_verdict(uuid) IS
  '0139: the caller''s standing on one project in one row: company role (live), seat, staffed, can open (the caller''s '
  'own projects_select), and the answers of can_write_project, can_write_production_items (can_write_project until '
  'that function exists), can_comment_project, can_manage_project_roster, can_access_project_money, '
  'can_access_project_deal, can_access_project_notes. A project the caller cannot open answers can_open false and '
  'nothing else. SECURITY INVOKER: it adds no rule of its own.';

-- §6 Post-conditions -------------------------------------------------------------------------
DO $$
DECLARE
  v_fn   text;
  v_def  boolean;
  v_oid  oid;
BEGIN
  FOR v_fn, v_def IN SELECT * FROM (VALUES
      ('public.is_live_workspace_admin_or_manager(uuid)', true),
      ('public.can_access_project_deal(uuid)', false),
      ('public.can_access_project_notes(uuid)', false),
      ('public.can_open_pipeline()', true),
      ('public.project_access_verdict(uuid)', false)) t(fn, def) LOOP
    v_oid := to_regprocedure(v_fn);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION '0139 post-condition failed: % is missing', v_fn;
    END IF;
    IF (SELECT prosecdef FROM pg_proc WHERE oid = v_oid) IS DISTINCT FROM v_def THEN
      RAISE EXCEPTION '0139 post-condition failed: % is not SECURITY %', v_fn, CASE WHEN v_def THEN 'DEFINER' ELSE 'INVOKER' END;
    END IF;
    IF NOT COALESCE((SELECT 'search_path=public' = ANY (proconfig) FROM pg_proc WHERE oid = v_oid), false) THEN
      RAISE EXCEPTION '0139 post-condition failed: % has no search_path = public', v_fn;
    END IF;
    IF has_function_privilege('anon', v_oid, 'EXECUTE') OR NOT has_function_privilege('authenticated', v_oid, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_proc, aclexplode(COALESCE(proacl, acldefault('f', proowner))) a
                   WHERE pg_proc.oid = v_oid AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION '0139 post-condition failed: % is not executable by authenticated alone among the client roles', v_fn;
    END IF;
  END LOOP;
  -- Nothing it relies on was touched.
  IF (SELECT prosecdef FROM pg_proc WHERE oid = 'public.can_access_project_money(uuid)'::regprocedure) IS NOT TRUE THEN
    RAISE EXCEPTION '0139 post-condition failed: can_access_project_money is no longer a definer';
  END IF;
END $$;
