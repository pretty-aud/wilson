-- =============================================================================
-- 0151_reviewer_and_no_team_rules.sql: the reviewer rule and the no-team rule
-- (the owner's rulings of 2026-12-09, build 6 of the assistant, clients and
-- Pipeline track). FUNCTION BODIES ONLY: no table is altered or locked.
--
-- WHAT CHANGES FOR PEOPLE
-- -----------------------
--   A reviewer seat on a project may create and change its assets, scenes,
--   shots, levels and experiences, and work on their own tasks (a task whose
--   assignee they are) and those tasks' links. They still may not delete or
--   put in the Trash any of them, create a task, hand their task to someone
--   else, touch another person's task or links, or change the project row,
--   its team, phases, milestones, budget, files or folders: those rules call
--   can_write_project, which does not say yes to reviewers.
--   A project with no team (no row at all in project_members) may be changed
--   only by an admin or a company manager of its company. A company user
--   opens and reads it, and may still comment (can_comment_project keeps its
--   no-team line: a comment is discussion, and it is how a user asks for a
--   team). Shot lists, edits, bins and takes close with the project
--   (can_edit_shot_lists loses its no-team line too).
--   A company manager who holds only a reviewer seat changes everything as a
--   company manager, as before (the first line of can_write_project).
--
-- WHAT THIS FILE DOES
-- -------------------
--   §1  can_write_project: 0110's body with exactly one line removed,
--       "OR NOT public.project_is_staffed(p_project)". Every other line is
--       0110's, word for word. It reaches every rule and function that calls
--       it (70 rules on 21 tables at 0150, fn_trash_authz,
--       can_presign_project_write, the office-server and Moth writers).
--   §2  can_edit_shot_lists: 0110's body with its no-team line removed, the
--       same way.
--   §3  can_write_production_items: 0150's body (exactly can_write_project)
--       plus "OR the caller holds a reviewer seat on the project"; a personal
--       space answers as can_write_project does. It is called by the insert
--       and update rules of assets, scenes, shots, levels and experiences, by
--       tasks_update (the caller's own task only) and by the three write
--       rules of task_links (the caller's own task only), all restated by 0150.
--   §4  COMMENTs; §5 post-conditions.
--
-- The pre-flight pins each body it replaces (0110's two, 0150's one) or this
-- file's own, so a re-run is safe and a body someone else changed stops it.
-- Re-run THIS file after any replay of 0013, 0084 or 0110 (each puts the
-- no-team line back, silently) and after any replay of 0150 (refused by 0150's
-- own pre-flight once this file is in). Suites 157 (the reviewer rule) and
-- 158 (the no-team rule); 156 holds before and after this file.
-- =============================================================================

SET LOCAL lock_timeout = '2s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  v_md5 TEXT;
  v_n   INT;
BEGIN
  IF to_regprocedure('public.can_write_production_items(uuid)') IS NULL THEN
    RAISE EXCEPTION '0151 refused: 0150 must be applied first (can_write_production_items is missing)';
  END IF;
  SELECT count(*) INTO v_n FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename IN ('assets', 'scenes', 'shots', 'levels', 'experiences', 'tasks', 'task_links')
     AND (COALESCE(qual, '') LIKE '%can_write_production_items(%' OR COALESCE(with_check, '') LIKE '%can_write_production_items(%');
  IF v_n <> 14 THEN
    RAISE EXCEPTION '0151 refused: % of the 14 rules 0150 restated call can_write_production_items; this file gives that function its reviewer arm, so every one must', v_n;
  END IF;

  SELECT md5(replace(prosrc, chr(13), '')) INTO v_md5 FROM pg_proc WHERE oid = 'public.can_write_project(uuid)'::regprocedure;
  IF v_md5 IS DISTINCT FROM '27d63e6982ef5aac91af41cc61b80cff'      -- 0110's body
     AND v_md5 IS DISTINCT FROM 'c8a421e25ebe7b9b4240bb807746cad0' THEN -- this file's §1
    RAISE EXCEPTION '0151 pre-flight failed: can_write_project is neither 0110''s body nor this file''s (md5 %): a later file restated it, and restating it here would take that change back', v_md5;
  END IF;
  SELECT md5(replace(prosrc, chr(13), '')) INTO v_md5 FROM pg_proc WHERE oid = 'public.can_edit_shot_lists(uuid)'::regprocedure;
  IF v_md5 IS DISTINCT FROM '2a8859eb6d84ecd7d94044cca411faa0'      -- 0110's body
     AND v_md5 IS DISTINCT FROM '1e7b080d431cc0f34998f6aaab44c02f' THEN -- this file's §2
    RAISE EXCEPTION '0151 pre-flight failed: can_edit_shot_lists is neither 0110''s body nor this file''s (md5 %)', v_md5;
  END IF;
  SELECT md5(replace(prosrc, chr(13), '')) INTO v_md5 FROM pg_proc WHERE oid = 'public.can_write_production_items(uuid)'::regprocedure;
  IF v_md5 IS DISTINCT FROM '91499eba644de6058447af1f16a366d2'      -- 0150's body
     AND v_md5 IS DISTINCT FROM '50fbb1cb748532f85d8d5dfda376324f' THEN -- this file's §3
    RAISE EXCEPTION '0151 pre-flight failed: can_write_production_items is neither 0150''s body nor this file''s (md5 %)', v_md5;
  END IF;
END $$;

-- §1 The central rule: no write on a project with no team, but for an admin or a company manager ----
CREATE OR REPLACE FUNCTION public.can_write_project(p_project uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
           WHEN (SELECT p.personal_owner_id FROM public.projects p WHERE p.id = p_project) IS NOT NULL
             THEN COALESCE((SELECT p.personal_owner_id = auth.uid() FROM public.projects p WHERE p.id = p_project), false)
           ELSE public.current_app_role() IN ('admin', 'manager')
             OR public.project_role_for(p_project) IN ('manager', 'member')
         END;
$$;

-- §2 Shot lists, edits, bins and takes close with the project ------------------------------
CREATE OR REPLACE FUNCTION public.can_edit_shot_lists(p_project uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
           WHEN (SELECT p.personal_owner_id FROM public.projects p WHERE p.id = p_project) IS NOT NULL
             THEN COALESCE((SELECT p.personal_owner_id = auth.uid() FROM public.projects p WHERE p.id = p_project), false)
           ELSE COALESCE(public.current_app_role() IN ('admin', 'manager'), FALSE)
             OR COALESCE(public.project_role_for(p_project) IN ('manager', 'member', 'reviewer'), FALSE)
         END;
$$;

-- §3 The reviewer arm ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_write_production_items(p_project uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
           WHEN (SELECT p.personal_owner_id FROM public.projects p WHERE p.id = p_project) IS NOT NULL
             THEN COALESCE(public.can_write_project(p_project), false)
           ELSE COALESCE(public.can_write_project(p_project), false)
             OR COALESCE(public.project_role_for(p_project) = 'reviewer', false)
         END;
$$;

-- Grants as 0033, 0084, 0110 and 0150 left them (CREATE OR REPLACE keeps them; stated again).
REVOKE EXECUTE ON FUNCTION public.can_write_project(uuid)          FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.can_edit_shot_lists(uuid)        FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.can_write_production_items(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.can_write_project(uuid)          TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.can_edit_shot_lists(uuid)        TO authenticated, service_role;
GRANT  EXECUTE ON FUNCTION public.can_write_production_items(uuid) TO authenticated, service_role;

-- §4 Comments --------------------------------------------------------------------------------
COMMENT ON FUNCTION public.can_write_project(uuid) IS
  '0013; 0110 (MO1); 0151: on a personal space, its owner only; otherwise app admin/manager, OR project_role manager/member. A project with no team is the admins'' and company managers'' alone (0151 removed the unstaffed line). Never true for a reviewer seat alone: a reviewer''s rights are can_write_production_items''. Used by every project-scoped entity write policy, fn_trash_authz and can_presign_project_write. Client mirror: project.entity.write in src/permissions/projectRoleMatrix.js (the LOCKSTEP invariant).';
COMMENT ON FUNCTION public.can_edit_shot_lists(uuid) IS
  '0084; 0110 (MO1); 0151: on a personal space, its owner only. Otherwise who may create and edit shot lists, their membership and edits: workspace admin/manager, or a project manager, member OR REVIEWER. A project with no team is the admins'' and company managers'' alone (0151 removed the unstaffed line). NEVER reuse it for scenes, shots, tasks, assets or budgets. Client mirror: project.shotlist.write in src/permissions/projectRoleMatrix.js (the LOCKSTEP invariant).';
COMMENT ON FUNCTION public.can_write_production_items(uuid) IS
  '0150; 0151: who may create and change a project''s assets, scenes, shots, levels and experiences, and work on their own tasks and those tasks'' links: can_write_project, or a reviewer seat on the project (a personal space: its owner only). Never NULL. Called by the INSERT and UPDATE rules of those five tables, tasks_update and the three write rules of task_links (0150), whose own conditions keep a reviewer out of the Trash and off other people''s tasks. Client mirror: project.items.write in src/permissions/projectRoleMatrix.js; build 1''s project_access_verdict.can_write_items follows it.';

-- §5 Post-conditions -------------------------------------------------------------------------
DO $$
BEGIN
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.can_write_project(uuid)'::regprocedure)
       IS DISTINCT FROM 'c8a421e25ebe7b9b4240bb807746cad0'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.can_edit_shot_lists(uuid)'::regprocedure)
       IS DISTINCT FROM '1e7b080d431cc0f34998f6aaab44c02f'
     OR (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.can_write_production_items(uuid)'::regprocedure)
       IS DISTINCT FROM '50fbb1cb748532f85d8d5dfda376324f' THEN
    RAISE EXCEPTION '0151 post-condition: a body is not this file''s';
  END IF;
  -- can_comment_project keeps 0110's body (its no-team line stays).
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc WHERE oid = 'public.can_comment_project(uuid)'::regprocedure)
       IS DISTINCT FROM 'cea48afd899bc63f1ba885848c26ca35' THEN
    RAISE EXCEPTION '0151 post-condition: can_comment_project is not 0110''s body';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.can_write_project(uuid)'::regprocedure)
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.can_edit_shot_lists(uuid)'::regprocedure)
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.can_write_production_items(uuid)'::regprocedure) THEN
    RAISE EXCEPTION '0151 post-condition: the three functions must stay SECURITY DEFINER (they read project_members inside policies)';
  END IF;
  IF has_function_privilege('anon', 'public.can_write_project(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.can_edit_shot_lists(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.can_write_production_items(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.can_write_project(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.can_edit_shot_lists(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.can_write_production_items(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0151 post-condition: EXECUTE grants are not as written (authenticated yes, anon no)';
  END IF;
END $$;
