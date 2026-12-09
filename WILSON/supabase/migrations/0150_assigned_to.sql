-- =============================================================================
-- 0150_assigned_to.sql: "assigned to", "yours", the list of projects with no
-- team, the task-link address check, and the rules of seven tables made ready
-- for the reviewer rule (the owner's rulings of 2026-12-09, build 6 of the
-- assistant, clients and Pipeline track).
--
-- NOTHING ANYONE MAY DO CHANGES IN THIS FILE. It adds columns, functions and
-- triggers, and it re-points the insert and update rules of seven tables at a
-- new function that, here, answers exactly what can_write_project answers.
-- 0151 changes behaviour: it gives that function its reviewer arm and takes the
-- no-team line out of can_write_project and can_edit_shot_lists, function
-- bodies only.
--
-- WHAT THIS FILE DOES
-- -------------------
--   §1  assignee_id uuid on assets, scenes, shots, levels and experiences: one
--       person, or nobody. Existing rows start empty.
--   §2  The person must be a member of the row's company: a composite foreign
--       key to workspace_members (workspace_id, user_id) whose ON DELETE SET
--       NULL (assignee_id) empties the field when the membership row goes.
--       One partial index per table serves it and the "mine" filter.
--   §3  fn_assignee_active_guard: an assignee whose membership is inactive is
--       refused (23514). AFTER, so it judges only a row that passed row
--       security (0110's reason: no oracle for a row the caller may not write).
--   §4  fn_workspace_members_assignee_clear: when a membership turns inactive,
--       every one of the five columns naming that person in that company is
--       emptied. A later reactivation does not put them back. Tasks keep their
--       own assignee as before.
--   §5  is_own_item(kind, id): true only when the row is assigned to the
--       caller (for a task, its assignee). SECURITY INVOKER: a row the caller
--       may not read is not theirs.
--   §6  projects_without_team(): the current company's live projects with no
--       seat at all, for a live admin of that company only (42501 otherwise).
--   §7  task_links_url_chk: a new or changed address starts with http:// or
--       https://, has no space and is at most 2000 characters. NOT VALID: rows
--       already there are not checked.
--   §8  can_write_production_items(project): here, COALESCE(can_write_project,
--       false), so every rule below admits exactly whom it admitted before.
--   §9  ALTER POLICY on fourteen clauses of seven tables. assets, scenes,
--       shots, levels, experiences: the INSERT check and the UPDATE using and
--       check call can_write_production_items where they called
--       can_write_project (assets' UPDATE check keeps can_write_project and
--       admits the new function only with deleted_at IS NULL, so the reviewer
--       arm of 0151 can never put an asset in the Trash). tasks' UPDATE and
--       the three write rules of task_links gain "or it is the caller's own
--       task and can_write_production_items" beside can_write_project.
--       Every other condition of every clause is carried word for word; the
--       pre-flight pins each clause's live text by md5 (deparsed under an empty
--       search_path, as 0137 did) and the post-condition pins the new text.
--       No policy is added or dropped: each table keeps its count, and the
--       has_active_membership sub-selects stay where they were.
--   §10 COMMENTs; §11 post-conditions.
--
-- Re-run: idempotent while can_write_production_items is this file's body.
-- After 0151 it refuses (a replay would take the reviewer arm back out):
-- replay 0151 after it instead. One transaction, no enum. Suites: 156 (new),
-- and the existing 03, 04, 11, 48 to 51 must stay green unchanged.
-- =============================================================================

SET LOCAL lock_timeout = '2s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  v_saved   TEXT := current_setting('search_path');
  v_md5     TEXT;
  v_bad     TEXT := '';
  r         RECORD;
BEGIN
  IF to_regprocedure('public.can_write_project(uuid)') IS NULL
     OR to_regprocedure('public.project_role_for(uuid)') IS NULL
     OR to_regprocedure('public.is_live_workspace_admin(uuid)') IS NULL
     OR to_regprocedure('public.current_workspace_id()') IS NULL
     OR to_regprocedure('public.has_active_membership(uuid)') IS NULL THEN
    RAISE EXCEPTION '0150 refused: can_write_project, project_role_for (0013/0110), is_live_workspace_admin (0093), current_workspace_id or has_active_membership is missing';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name IN ('assets', 'scenes', 'shots', 'levels', 'experiences')
         AND column_name IN ('workspace_id', 'project_id')) <> 10 THEN
    RAISE EXCEPTION '0150 refused: one of assets, scenes, shots, levels, experiences lacks workspace_id or project_id';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.workspace_members'::regclass AND contype = 'p'
                    AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = 'public.workspace_members'::regclass AND attname = 'workspace_id'),
                                       (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.workspace_members'::regclass AND attname = 'user_id')]::int2[]) THEN
    RAISE EXCEPTION '0150 refused: workspace_members has no primary key (workspace_id, user_id) for the assignee foreign key';
  END IF;
  -- §4's definer empties rows row security would hide from the caller.
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0150 refused: % does not bypass row security, so fn_workspace_members_assignee_clear could not empty every row', current_user;
  END IF;
  -- Every lock this file needs, in one statement, before anything changes: a
  -- busy database then makes the file wait once (or fail after lock_timeout and
  -- roll back), never queue a dozen times while readers pile up behind it.
  -- Inside the DO block, so a runner that applies statement by statement takes
  -- it in its own short transaction and the file still runs.
  LOCK TABLE public.assets, public.scenes, public.shots, public.levels, public.experiences,
             public.tasks, public.task_links IN ACCESS EXCLUSIVE MODE;
  LOCK TABLE public.workspace_members IN SHARE ROW EXCLUSIVE MODE;
  -- A replay after 0151 would take the reviewer arm back out.
  IF to_regprocedure('public.can_write_production_items(uuid)') IS NOT NULL THEN
    SELECT md5(replace(prosrc, chr(13), '')) INTO v_md5
      FROM pg_proc WHERE oid = 'public.can_write_production_items(uuid)'::regprocedure;
    IF v_md5 IS DISTINCT FROM '91499eba644de6058447af1f16a366d2' THEN   -- this file's §8 body
      RAISE EXCEPTION '0150 refused: can_write_production_items is not this file''s body (md5 %): 0151 or later restated it, and replaying 0150 would take that back. Replay 0151 instead.', v_md5;
    END IF;
  END IF;
  -- The fourteen clauses §9 restates: each must be the live text this file was
  -- built on (0137's, read on wilson-dev 2026-12-09) or this file's own.
  PERFORM set_config('search_path', '', true);
  FOR r IN
    SELECT x.tbl, x.pol, x.clause, x.was, x.now_
      FROM (VALUES
        ('assets',      'assets_insert',      'check', '8bce36881a6a8a26ef2fe55f4fa914f0', 'b51e718bc731978d0cb6f5ccfb914438'),
        ('assets',      'assets_update',      'using', '8bce36881a6a8a26ef2fe55f4fa914f0', 'b51e718bc731978d0cb6f5ccfb914438'),
        ('assets',      'assets_update',      'check', 'e0f895133343d3bac0d67f7718f72405', '2ee0293d0eb606c4f55b4d84e1be3581'),
        ('scenes',      'scenes_insert',      'check', 'e7fc29e66a73d39b97a0c46a1b2b349c', 'e755c531260b9f974642ec939aae401f'),
        ('scenes',      'scenes_update',      'using', 'e7fc29e66a73d39b97a0c46a1b2b349c', 'e755c531260b9f974642ec939aae401f'),
        ('scenes',      'scenes_update',      'check', '68f6619e17e1a11f6b57f42b7d7ea2cc', 'ef11757d7d0063bce80d0719adafb79c'),
        ('shots',       'shots_insert',       'check', '3d95d4beab6f71ade6ff4abccacab63f', 'd299ac8aabcdf7da74b2d070a7d29923'),
        ('shots',       'shots_update',       'using', '3d95d4beab6f71ade6ff4abccacab63f', 'd299ac8aabcdf7da74b2d070a7d29923'),
        ('shots',       'shots_update',       'check', '68904cea135c1b4beb0fad314e195bca', 'cae80ccebe3bd6a6da0c8c4a3e973bd5'),
        ('levels',      'levels_insert',      'check', '77bc5b12ae6f5e617c49fe6b1c82cbd8', '654de514e93ad886b44b1c931d26ef29'),
        ('levels',      'levels_update',      'using', '77bc5b12ae6f5e617c49fe6b1c82cbd8', '654de514e93ad886b44b1c931d26ef29'),
        ('levels',      'levels_update',      'check', 'e8293a736f761c0370cb1b01b8685b3f', '4fffd6b9dfd81d7cb3154beeae8f291c'),
        ('experiences', 'experiences_insert', 'check', 'c1821a262e0e9154d73d9348356401a7', '4c3fb04b36e9755952f7959fc7697b5c'),
        ('experiences', 'experiences_update', 'using', 'c1821a262e0e9154d73d9348356401a7', '4c3fb04b36e9755952f7959fc7697b5c'),
        ('experiences', 'experiences_update', 'check', '404d791b0286bde35179fa608b0786ec', '3c07fdb523ad822ec68886685a9f4b09'),
        ('tasks',       'tasks_update',       'using', 'bf344afd3d6121caf4cf6a35ef4bda04', '44791f78203430dcd4632544a5d3139d'),
        ('tasks',       'tasks_update',       'check', 'd1af2bab53f8a8be7e823a3bd1d0ecf3', 'bd98aebdbadbfe8d28ade3c2b04a50dd'),
        ('task_links',  'task_links_insert',  'check', '86266bf52bccfe3b0c35c32ea5419715', 'f92d493071c53a7295c33ddc804b0408'),
        ('task_links',  'task_links_update',  'using', '86266bf52bccfe3b0c35c32ea5419715', 'f92d493071c53a7295c33ddc804b0408'),
        ('task_links',  'task_links_delete',  'using', '86266bf52bccfe3b0c35c32ea5419715', 'f92d493071c53a7295c33ddc804b0408')
      ) AS x(tbl, pol, clause, was, now_)
  LOOP
    SELECT md5(COALESCE(pg_catalog.pg_get_expr(CASE r.clause WHEN 'using' THEN pol.polqual ELSE pol.polwithcheck END,
                                               pol.polrelid), ''))
      INTO v_md5
      FROM pg_catalog.pg_policy pol
     WHERE pol.polrelid = pg_catalog.to_regclass('public.' || r.tbl) AND pol.polname = r.pol;
    IF v_md5 IS NULL OR v_md5 NOT IN (r.was, r.now_) THEN
      v_bad := v_bad || format(' %s.%s %s (md5 %s);', r.tbl, r.pol, r.clause, COALESCE(v_md5, 'missing'));
    END IF;
  END LOOP;
  PERFORM set_config('search_path', v_saved, true);
  IF v_bad <> '' THEN
    RAISE EXCEPTION '0150 pre-flight failed: these clauses are neither the text 0150 was built on nor its own, so restating them could drop a condition another file added:%', v_bad;
  END IF;
END $$;

-- §1 The columns ------------------------------------------------------------------
ALTER TABLE public.assets      ADD COLUMN IF NOT EXISTS assignee_id uuid;
ALTER TABLE public.scenes      ADD COLUMN IF NOT EXISTS assignee_id uuid;
ALTER TABLE public.shots       ADD COLUMN IF NOT EXISTS assignee_id uuid;
ALTER TABLE public.levels      ADD COLUMN IF NOT EXISTS assignee_id uuid;
ALTER TABLE public.experiences ADD COLUMN IF NOT EXISTS assignee_id uuid;

-- §2 A member of the row's company; emptied when the membership row goes ----------
-- MATCH SIMPLE: an empty assignee is never checked. ON DELETE SET NULL (column
-- list) empties only assignee_id, never workspace_id (PostgreSQL 15 or later).
ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_assignee_member_fkey;
ALTER TABLE public.assets ADD CONSTRAINT assets_assignee_member_fkey
  FOREIGN KEY (workspace_id, assignee_id) REFERENCES public.workspace_members (workspace_id, user_id)
  ON DELETE SET NULL (assignee_id);
ALTER TABLE public.scenes DROP CONSTRAINT IF EXISTS scenes_assignee_member_fkey;
ALTER TABLE public.scenes ADD CONSTRAINT scenes_assignee_member_fkey
  FOREIGN KEY (workspace_id, assignee_id) REFERENCES public.workspace_members (workspace_id, user_id)
  ON DELETE SET NULL (assignee_id);
ALTER TABLE public.shots DROP CONSTRAINT IF EXISTS shots_assignee_member_fkey;
ALTER TABLE public.shots ADD CONSTRAINT shots_assignee_member_fkey
  FOREIGN KEY (workspace_id, assignee_id) REFERENCES public.workspace_members (workspace_id, user_id)
  ON DELETE SET NULL (assignee_id);
ALTER TABLE public.levels DROP CONSTRAINT IF EXISTS levels_assignee_member_fkey;
ALTER TABLE public.levels ADD CONSTRAINT levels_assignee_member_fkey
  FOREIGN KEY (workspace_id, assignee_id) REFERENCES public.workspace_members (workspace_id, user_id)
  ON DELETE SET NULL (assignee_id);
ALTER TABLE public.experiences DROP CONSTRAINT IF EXISTS experiences_assignee_member_fkey;
ALTER TABLE public.experiences ADD CONSTRAINT experiences_assignee_member_fkey
  FOREIGN KEY (workspace_id, assignee_id) REFERENCES public.workspace_members (workspace_id, user_id)
  ON DELETE SET NULL (assignee_id);

CREATE INDEX IF NOT EXISTS assets_assignee_idx      ON public.assets      (workspace_id, assignee_id) WHERE assignee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS scenes_assignee_idx      ON public.scenes      (workspace_id, assignee_id) WHERE assignee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS shots_assignee_idx       ON public.shots       (workspace_id, assignee_id) WHERE assignee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS levels_assignee_idx      ON public.levels      (workspace_id, assignee_id) WHERE assignee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS experiences_assignee_idx ON public.experiences (workspace_id, assignee_id) WHERE assignee_id IS NOT NULL;

-- §3 An inactive member cannot be assigned ----------------------------------------
CREATE OR REPLACE FUNCTION public.fn_assignee_active_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.assignee_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.workspace_members wm
                      WHERE wm.workspace_id = NEW.workspace_id
                        AND wm.user_id = NEW.assignee_id
                        AND wm.is_active) THEN
    RAISE EXCEPTION 'That person is no longer in this company.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_assignee_active_guard() FROM PUBLIC, anon, authenticated;

-- AFTER, so a caller row security refuses gets that refusal, never this
-- sentence. The foreign key's own check (also AFTER) answers a non-member.
CREATE OR REPLACE TRIGGER trg_assets_assignee_guard
  AFTER INSERT OR UPDATE OF assignee_id, workspace_id ON public.assets
  FOR EACH ROW WHEN (NEW.assignee_id IS NOT NULL) EXECUTE FUNCTION public.fn_assignee_active_guard();
CREATE OR REPLACE TRIGGER trg_scenes_assignee_guard
  AFTER INSERT OR UPDATE OF assignee_id, workspace_id ON public.scenes
  FOR EACH ROW WHEN (NEW.assignee_id IS NOT NULL) EXECUTE FUNCTION public.fn_assignee_active_guard();
CREATE OR REPLACE TRIGGER trg_shots_assignee_guard
  AFTER INSERT OR UPDATE OF assignee_id, workspace_id ON public.shots
  FOR EACH ROW WHEN (NEW.assignee_id IS NOT NULL) EXECUTE FUNCTION public.fn_assignee_active_guard();
CREATE OR REPLACE TRIGGER trg_levels_assignee_guard
  AFTER INSERT OR UPDATE OF assignee_id, workspace_id ON public.levels
  FOR EACH ROW WHEN (NEW.assignee_id IS NOT NULL) EXECUTE FUNCTION public.fn_assignee_active_guard();
CREATE OR REPLACE TRIGGER trg_experiences_assignee_guard
  AFTER INSERT OR UPDATE OF assignee_id, workspace_id ON public.experiences
  FOR EACH ROW WHEN (NEW.assignee_id IS NOT NULL) EXECUTE FUNCTION public.fn_assignee_active_guard();

-- §4 Leaving the company empties the field ----------------------------------------
-- A definer owned by a role that bypasses row security (checked in §0): the
-- person who deactivates a member may not be able to write every row that
-- names them (a personal space is its owner's alone).
CREATE OR REPLACE FUNCTION public.fn_workspace_members_assignee_clear()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.assets      SET assignee_id = NULL WHERE workspace_id = NEW.workspace_id AND assignee_id = NEW.user_id;
  UPDATE public.scenes      SET assignee_id = NULL WHERE workspace_id = NEW.workspace_id AND assignee_id = NEW.user_id;
  UPDATE public.shots       SET assignee_id = NULL WHERE workspace_id = NEW.workspace_id AND assignee_id = NEW.user_id;
  UPDATE public.levels      SET assignee_id = NULL WHERE workspace_id = NEW.workspace_id AND assignee_id = NEW.user_id;
  UPDATE public.experiences SET assignee_id = NULL WHERE workspace_id = NEW.workspace_id AND assignee_id = NEW.user_id;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_workspace_members_assignee_clear() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_workspace_members_assignee_clear
  AFTER UPDATE OF is_active ON public.workspace_members
  FOR EACH ROW WHEN (OLD.is_active IS TRUE AND NEW.is_active IS NOT TRUE)
  EXECUTE FUNCTION public.fn_workspace_members_assignee_clear();

-- §5 "Yours" ------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_own_item(p_kind text, p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_me    uuid := auth.uid();
  v_owner uuid;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('task', 'asset', 'scene', 'shot', 'level', 'experience') THEN
    RAISE EXCEPTION 'is_own_item: % is not a kind of thing (task, asset, scene, shot, level, experience)', p_kind
      USING ERRCODE = '22023';
  END IF;
  IF v_me IS NULL OR p_id IS NULL THEN
    RETURN false;
  END IF;
  CASE p_kind
    WHEN 'task'       THEN SELECT t.assignee_id INTO v_owner FROM public.tasks t       WHERE t.id = p_id;
    WHEN 'asset'      THEN SELECT a.assignee_id INTO v_owner FROM public.assets a      WHERE a.id = p_id;
    WHEN 'scene'      THEN SELECT s.assignee_id INTO v_owner FROM public.scenes s      WHERE s.id = p_id;
    WHEN 'shot'       THEN SELECT s.assignee_id INTO v_owner FROM public.shots s       WHERE s.id = p_id;
    WHEN 'level'      THEN SELECT l.assignee_id INTO v_owner FROM public.levels l      WHERE l.id = p_id;
    WHEN 'experience' THEN SELECT e.assignee_id INTO v_owner FROM public.experiences e WHERE e.id = p_id;
  END CASE;
  RETURN COALESCE(v_owner = v_me, false);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.is_own_item(text, uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.is_own_item(text, uuid) TO authenticated, service_role;

-- §6 The projects with no team, for an admin -----------------------------------------
CREATE OR REPLACE FUNCTION public.projects_without_team()
RETURNS TABLE (id uuid, title text, status text, is_private boolean, created_at timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ws uuid := public.current_workspace_id();
BEGIN
  IF v_ws IS NULL OR NOT COALESCE(public.is_live_workspace_admin(v_ws), false) THEN
    RAISE EXCEPTION 'Only an admin of this company can list its projects with no team.'
      USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT p.id, p.title, p.status::text, p.is_private, p.created_at
      FROM public.projects p
     WHERE p.workspace_id = v_ws
       AND p.deleted_at IS NULL
       AND p.personal_owner_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = p.id)
     ORDER BY p.title, p.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.projects_without_team() FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.projects_without_team() TO authenticated, service_role;

-- §7 A task link's address ------------------------------------------------------------
ALTER TABLE public.task_links DROP CONSTRAINT IF EXISTS task_links_url_chk;
ALTER TABLE public.task_links ADD CONSTRAINT task_links_url_chk
  CHECK (url ~* '^https?://[^[:space:]]+$' AND char_length(url) <= 2000) NOT VALID;

-- §8 The reviewer rule's function, answering today's rule -------------------------------
CREATE OR REPLACE FUNCTION public.can_write_production_items(p_project uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(public.can_write_project(p_project), false);
$$;

REVOKE EXECUTE ON FUNCTION public.can_write_production_items(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.can_write_production_items(uuid) TO authenticated, service_role;

-- §9 The rules of seven tables call it -----------------------------------------------------
ALTER POLICY assets_insert ON public.assets
  WITH CHECK ((workspace_id = public.current_workspace_id())
              AND (SELECT public.has_active_membership(public.current_workspace_id()))
              AND public.can_write_production_items(project_id)
              AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = assets.project_id)));
ALTER POLICY assets_update ON public.assets
  USING ((workspace_id = public.current_workspace_id())
         AND (SELECT public.has_active_membership(public.current_workspace_id()))
         AND public.can_write_production_items(project_id)
         AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = assets.project_id)))
  WITH CHECK ((workspace_id = public.current_workspace_id())
              AND (public.can_write_project(project_id)
                   OR (public.can_write_production_items(project_id) AND deleted_at IS NULL))
              AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = assets.project_id)));

ALTER POLICY scenes_insert ON public.scenes
  WITH CHECK ((workspace_id = public.current_workspace_id())
              AND (SELECT public.has_active_membership(public.current_workspace_id()))
              AND public.can_write_production_items(project_id)
              AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = scenes.project_id)));
ALTER POLICY scenes_update ON public.scenes
  USING ((workspace_id = public.current_workspace_id())
         AND (SELECT public.has_active_membership(public.current_workspace_id()))
         AND public.can_write_production_items(project_id)
         AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = scenes.project_id)))
  WITH CHECK ((workspace_id = public.current_workspace_id())
              AND public.can_write_production_items(project_id)
              AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = scenes.project_id)));

ALTER POLICY shots_insert ON public.shots
  WITH CHECK ((workspace_id = public.current_workspace_id())
              AND (SELECT public.has_active_membership(public.current_workspace_id()))
              AND public.can_write_production_items(project_id)
              AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = shots.project_id)));
ALTER POLICY shots_update ON public.shots
  USING ((workspace_id = public.current_workspace_id())
         AND (SELECT public.has_active_membership(public.current_workspace_id()))
         AND public.can_write_production_items(project_id)
         AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = shots.project_id)))
  WITH CHECK ((workspace_id = public.current_workspace_id())
              AND public.can_write_production_items(project_id)
              AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = shots.project_id)));

ALTER POLICY levels_insert ON public.levels
  WITH CHECK ((workspace_id = public.current_workspace_id())
              AND (SELECT public.has_active_membership(public.current_workspace_id()))
              AND public.can_write_production_items(project_id)
              AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = levels.project_id)));
ALTER POLICY levels_update ON public.levels
  USING ((workspace_id = public.current_workspace_id())
         AND (SELECT public.has_active_membership(public.current_workspace_id()))
         AND public.can_write_production_items(project_id)
         AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = levels.project_id)))
  WITH CHECK ((workspace_id = public.current_workspace_id())
              AND public.can_write_production_items(project_id)
              AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = levels.project_id)));

ALTER POLICY experiences_insert ON public.experiences
  WITH CHECK ((workspace_id = public.current_workspace_id())
              AND (SELECT public.has_active_membership(public.current_workspace_id()))
              AND public.can_write_production_items(project_id)
              AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = experiences.project_id)));
ALTER POLICY experiences_update ON public.experiences
  USING ((workspace_id = public.current_workspace_id())
         AND (SELECT public.has_active_membership(public.current_workspace_id()))
         AND public.can_write_production_items(project_id)
         AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = experiences.project_id)))
  WITH CHECK ((workspace_id = public.current_workspace_id())
              AND public.can_write_production_items(project_id)
              AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = experiences.project_id)));

-- A task: the central rule as before, or the caller's own task under the new
-- function. The check keeps it the caller's and out of the Trash, so that arm
-- can neither hand a task to someone else nor put it in the Trash.
ALTER POLICY tasks_update ON public.tasks
  USING ((workspace_id = public.current_workspace_id())
         AND (SELECT public.has_active_membership(public.current_workspace_id()))
         AND (public.can_write_project(project_id)
              OR (assignee_id = auth.uid() AND public.can_write_production_items(project_id)))
         AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = tasks.project_id)))
  WITH CHECK ((workspace_id = public.current_workspace_id())
              AND (public.can_write_project(project_id)
                   OR (assignee_id = auth.uid() AND deleted_at IS NULL
                       AND public.can_write_production_items(project_id)))
              AND (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = tasks.project_id)));

ALTER POLICY task_links_insert ON public.task_links
  WITH CHECK (EXISTS (SELECT 1 FROM public.tasks t
                       WHERE t.id = task_links.task_id
                         AND t.workspace_id = public.current_workspace_id()
                         AND (SELECT public.has_active_membership(public.current_workspace_id()))
                         AND (public.can_write_project(t.project_id)
                              OR (t.assignee_id = auth.uid() AND public.can_write_production_items(t.project_id)))));
ALTER POLICY task_links_update ON public.task_links
  USING (EXISTS (SELECT 1 FROM public.tasks t
                  WHERE t.id = task_links.task_id
                    AND t.workspace_id = public.current_workspace_id()
                    AND (SELECT public.has_active_membership(public.current_workspace_id()))
                    AND (public.can_write_project(t.project_id)
                         OR (t.assignee_id = auth.uid() AND public.can_write_production_items(t.project_id)))));
ALTER POLICY task_links_delete ON public.task_links
  USING (EXISTS (SELECT 1 FROM public.tasks t
                  WHERE t.id = task_links.task_id
                    AND t.workspace_id = public.current_workspace_id()
                    AND (SELECT public.has_active_membership(public.current_workspace_id()))
                    AND (public.can_write_project(t.project_id)
                         OR (t.assignee_id = auth.uid() AND public.can_write_production_items(t.project_id)))));

-- §10 Comments ---------------------------------------------------------------------------
COMMENT ON COLUMN public.assets.assignee_id IS
  '0150: the one person this asset is assigned to, or nobody. A member of the row''s company (assets_assignee_member_fkey), active when assigned (fn_assignee_active_guard); emptied when they leave (the key''s ON DELETE SET NULL, fn_workspace_members_assignee_clear). Written by whoever may change the row.';
COMMENT ON COLUMN public.scenes.assignee_id IS
  '0150: the one person this scene is assigned to, or nobody. As assets.assignee_id.';
COMMENT ON COLUMN public.shots.assignee_id IS
  '0150: the one person this shot is assigned to, or nobody. As assets.assignee_id.';
COMMENT ON COLUMN public.levels.assignee_id IS
  '0150: the one person this level is assigned to, or nobody. As assets.assignee_id.';
COMMENT ON COLUMN public.experiences.assignee_id IS
  '0150: the one person this experience is assigned to, or nobody. As assets.assignee_id.';
COMMENT ON FUNCTION public.is_own_item(text, uuid) IS
  '0150: true only when the row of that kind is assigned to the caller (a task: its assignee). False when unassigned, assigned to another, missing, or not readable by the caller (INVOKER). Nothing else makes a thing yours: not having made it, not reviewing it, not a task of yours attached to it. An unknown kind raises 22023. Call it as the person: under the service role auth.uid() is NULL and the answer is false.';
COMMENT ON FUNCTION public.projects_without_team() IS
  '0150: the current company''s live projects (not in the Trash, not personal spaces) with no seat at all, for a live admin of that company (is_live_workspace_admin, the membership row, not the token). Anyone else: 42501.';
COMMENT ON FUNCTION public.can_write_production_items(uuid) IS
  '0150: who may create and change a project''s assets, scenes, shots, levels and experiences, and work on their own tasks and those tasks'' links. Called by the INSERT and UPDATE rules of those five tables, tasks_update and the three write rules of task_links. Never NULL. In 0150 it is exactly can_write_project; 0151 adds the reviewer seat. Client mirror: project.items.write in src/permissions/projectRoleMatrix.js; build 1''s project_access_verdict.can_write_items follows it.';
COMMENT ON CONSTRAINT task_links_url_chk ON public.task_links IS
  '0150: a new or changed address starts with http:// or https://, has no space, at most 2000 characters. NOT VALID: rows already there are not checked.';

-- §11 Post-conditions ---------------------------------------------------------------------
DO $$
DECLARE
  v_saved TEXT := current_setting('search_path');
  v_n     INT;
  v_bad   TEXT := '';
  r       RECORD;
BEGIN
  SELECT count(*) INTO v_n FROM information_schema.columns
   WHERE table_schema = 'public' AND column_name = 'assignee_id' AND data_type = 'uuid' AND is_nullable = 'YES'
     AND table_name IN ('assets', 'scenes', 'shots', 'levels', 'experiences');
  IF v_n <> 5 THEN RAISE EXCEPTION '0150 post-condition: % of 5 assignee_id columns are nullable uuid', v_n; END IF;

  SELECT count(*) INTO v_n FROM pg_constraint c
   WHERE c.contype = 'f' AND c.conname IN ('assets_assignee_member_fkey', 'scenes_assignee_member_fkey', 'shots_assignee_member_fkey',
                                            'levels_assignee_member_fkey', 'experiences_assignee_member_fkey')
     AND c.confrelid = 'public.workspace_members'::regclass AND c.confdeltype = 'n'
     AND cardinality(c.confdelsetcols) = 1
     AND (SELECT attname FROM pg_attribute WHERE attrelid = c.conrelid AND attnum = c.confdelsetcols[1]) = 'assignee_id';
  IF v_n <> 5 THEN RAISE EXCEPTION '0150 post-condition: % of 5 assignee keys empty only assignee_id on a membership''s deletion', v_n; END IF;

  SELECT count(*) INTO v_n FROM pg_trigger t
   WHERE NOT t.tgisinternal AND t.tgfoid = 'public.fn_assignee_active_guard()'::regprocedure
     AND t.tgrelid IN ('public.assets'::regclass, 'public.scenes'::regclass, 'public.shots'::regclass,
                       'public.levels'::regclass, 'public.experiences'::regclass);
  IF v_n <> 5 THEN RAISE EXCEPTION '0150 post-condition: the active-assignee guard is on % of 5 tables', v_n; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgrelid = 'public.workspace_members'::regclass
                    AND tgfoid = 'public.fn_workspace_members_assignee_clear()'::regprocedure) THEN
    RAISE EXCEPTION '0150 post-condition: leaving the company would not empty the five assignee columns';
  END IF;

  IF (SELECT prosecdef FROM pg_proc WHERE oid = 'public.is_own_item(text, uuid)'::regprocedure)
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.projects_without_team()'::regprocedure)
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.can_write_production_items(uuid)'::regprocedure) THEN
    RAISE EXCEPTION '0150 post-condition: is_own_item must be INVOKER, projects_without_team and can_write_production_items DEFINER';
  END IF;
  IF has_function_privilege('anon', 'public.is_own_item(text, uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.projects_without_team()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.can_write_production_items(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_assignee_active_guard()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_assignee_active_guard()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_workspace_members_assignee_clear()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_workspace_members_assignee_clear()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.is_own_item(text, uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.projects_without_team()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.can_write_production_items(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0150 post-condition: a function''s EXECUTE grant is not as written (anon none, the two triggers nobody, the three readers authenticated)';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.task_links'::regclass AND conname = 'task_links_url_chk'
                    AND contype = 'c') THEN
    RAISE EXCEPTION '0150 post-condition: task_links_url_chk is missing';
  END IF;

  -- Every table keeps its count of rules: nothing added, nothing dropped.
  FOR r IN SELECT x.tbl, x.n FROM (VALUES ('assets', 4), ('scenes', 4), ('shots', 4), ('levels', 4), ('experiences', 4),
                                          ('tasks', 4), ('task_links', 4)) AS x(tbl, n) LOOP
    SELECT count(*) INTO v_n FROM pg_policies WHERE schemaname = 'public' AND tablename = r.tbl;
    IF v_n <> r.n THEN v_bad := v_bad || format(' %s has %s rules, not %s;', r.tbl, v_n, r.n); END IF;
  END LOOP;

  -- Every restated clause is exactly this file's text (no condition lost or added).
  PERFORM set_config('search_path', '', true);
  FOR r IN
    SELECT x.tbl, x.pol, x.clause, x.now_
      FROM (VALUES
        ('assets',      'assets_insert',      'check', 'b51e718bc731978d0cb6f5ccfb914438'),
        ('assets',      'assets_update',      'using', 'b51e718bc731978d0cb6f5ccfb914438'),
        ('assets',      'assets_update',      'check', '2ee0293d0eb606c4f55b4d84e1be3581'),
        ('scenes',      'scenes_insert',      'check', 'e755c531260b9f974642ec939aae401f'),
        ('scenes',      'scenes_update',      'using', 'e755c531260b9f974642ec939aae401f'),
        ('scenes',      'scenes_update',      'check', 'ef11757d7d0063bce80d0719adafb79c'),
        ('shots',       'shots_insert',       'check', 'd299ac8aabcdf7da74b2d070a7d29923'),
        ('shots',       'shots_update',       'using', 'd299ac8aabcdf7da74b2d070a7d29923'),
        ('shots',       'shots_update',       'check', 'cae80ccebe3bd6a6da0c8c4a3e973bd5'),
        ('levels',      'levels_insert',      'check', '654de514e93ad886b44b1c931d26ef29'),
        ('levels',      'levels_update',      'using', '654de514e93ad886b44b1c931d26ef29'),
        ('levels',      'levels_update',      'check', '4fffd6b9dfd81d7cb3154beeae8f291c'),
        ('experiences', 'experiences_insert', 'check', '4c3fb04b36e9755952f7959fc7697b5c'),
        ('experiences', 'experiences_update', 'using', '4c3fb04b36e9755952f7959fc7697b5c'),
        ('experiences', 'experiences_update', 'check', '3c07fdb523ad822ec68886685a9f4b09'),
        ('tasks',       'tasks_update',       'using', '44791f78203430dcd4632544a5d3139d'),
        ('tasks',       'tasks_update',       'check', 'bd98aebdbadbfe8d28ade3c2b04a50dd'),
        ('task_links',  'task_links_insert',  'check', 'f92d493071c53a7295c33ddc804b0408'),
        ('task_links',  'task_links_update',  'using', 'f92d493071c53a7295c33ddc804b0408'),
        ('task_links',  'task_links_delete',  'using', 'f92d493071c53a7295c33ddc804b0408')
      ) AS x(tbl, pol, clause, now_)
  LOOP
    IF (SELECT md5(COALESCE(pg_catalog.pg_get_expr(CASE r.clause WHEN 'using' THEN pol.polqual ELSE pol.polwithcheck END,
                                                   pol.polrelid), ''))
          FROM pg_catalog.pg_policy pol
         WHERE pol.polrelid = pg_catalog.to_regclass('public.' || r.tbl) AND pol.polname = r.pol) IS DISTINCT FROM r.now_ THEN
      v_bad := v_bad || format(' %s.%s %s is not this file''s text;', r.tbl, r.pol, r.clause);
    END IF;
  END LOOP;
  PERFORM set_config('search_path', v_saved, true);
  IF v_bad <> '' THEN
    RAISE EXCEPTION '0150 post-condition:%', v_bad;
  END IF;
END $$;
