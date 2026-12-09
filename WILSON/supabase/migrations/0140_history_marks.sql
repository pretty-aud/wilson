-- =============================================================================
-- 0140_history_marks.sql — the assistant, clients and Pipeline, step B: where a change came from, which request
-- made it, and history for six more kinds of thing.
--
-- WHAT THIS CHANGES
-- -----------------
--   §1  edit_history.via (app, assistant, assistant_slack, scheduled, system; NULL on older rows) and
--       edit_history.turn_id (the assistant request that made the change). Nullable, no backfill.
--   §2  edit_history_entity_type_check is dropped and added again: the fourteen names it admits, word for word, and
--       fifteen more, every one admitted before any table writes it: scenes, shots, levels, experiences, milestones,
--       task_items (this file), and the sales tables of the later steps (clients, client_links, project_links,
--       project_deals, project_payments, project_notes, client_notes, company_notes, slack_channel_links).
--   §3  edit_history_project_of (0108) restated: 0108's body word for word, plus ONE arm for the kinds that carry
--       their own project_id. Every other kind still answers NULL (the admins' alone), so a kind it does not know
--       fails closed. Pinned by md5 before and after.
--   §4  trg_edit_history_stamp, BEFORE INSERT on edit_history (the precedent: trg_edit_history_money, 0088):
--       (a) a row of a project-level sales kind (project_deals, project_payments, project_notes,
--       slack_channel_links), and a projects row that carries the old Budget amount (budget_total, money by her
--       answer of 2026-12-09), is money: is_financial = true, so edit_history_select's existing money arm limits it
--       to can_access_project_money, the money rule, with no change to the policy. §4c flags the projects rows
--       already written that carry it, the same way (a narrowing; no value changes);
--       (b) via and turn_id, read from the transaction's settings wilson.surface / wilson.turn_id, else from the
--       request headers x-wilson-surface / x-wilson-turn (PostgREST's request.headers). The actor stays auth.uid():
--       a person can never be marked "scheduled" or "system". A bad value costs the mark, never the row.
--   §5  fn_edit_history_capture (not restated: its md5 is the same after this file) attached to scenes, shots,
--       levels, experiences, milestones and task_items.
--   §6  fn_audit_touch attached to scenes, shots, levels, experiences and milestones, so the database fills
--       created_by and updated_by (task_items has it since 0096).
--   §7  my_turn_changes(turn): the caller's own history rows of one request, for Undo, whoever may open History:
--       on a project the caller can still open (and, for a money row, still passes the money rule), or of a
--       company-level thing the caller may still read (a client, its links and notes, the company notes).
--   §8  project_last_activity(projects): for Quiet, the time of the last change on each project the caller passes
--       the money rule on, from every person's history (scheduled and system writes do not count), and nothing
--       else: a project's manager who may not read History still gets a true time.
--
-- Not changed: the recorder, edit_history_select, trg_edit_history_money, the purge, the restamp and the walks
-- (which know the fourteen older kinds by name: a run of edit_history_restamp() would reset the new kinds'
-- project to NULL, admins only; it narrows, never widens). 0108 cannot be replayed after this file: its pre-flight
-- counts fourteen tables on the recorder.
--
-- One transaction, re-runnable, no enum. Suite 142_history_marks.sql.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  v_qual text;
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0140 refused: % does not bypass row security', current_user;
  END IF;
  IF to_regprocedure('public.can_access_project_deal(uuid)') IS NULL THEN
    RAISE EXCEPTION '0140 refused: 0139 must be applied first';
  END IF;
  -- The resolver is replaced only over 0108's body or this file's own.
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
       WHERE oid = 'public.edit_history_project_of(text,jsonb)'::regprocedure)
       NOT IN ('8dc788604c65acdf5263c72449c5d156', 'dfa33fd4477a26052d42dc997bf06b96') THEN
    RAISE EXCEPTION '0140 refused: edit_history_project_of is neither 0108''s nor this file''s';
  END IF;
  -- The recorder this file attaches is 0108's, unchanged.
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
       WHERE oid = 'public.fn_edit_history_capture()'::regprocedure) <> 'b988b1556527e363f8e032fd4587b911' THEN
    RAISE EXCEPTION '0140 refused: fn_edit_history_capture is not 0108''s body';
  END IF;
  -- The sales kinds' protection is the policy's money arm: it must be there.
  SELECT qual INTO v_qual FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'edit_history' AND policyname = 'edit_history_select';
  IF v_qual IS NULL OR position('NOT is_financial' IN v_qual) = 0
     OR position('can_access_project_money(project_id)' IN v_qual) = 0
     OR (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'edit_history') <> 1 THEN
    RAISE EXCEPTION '0140 refused: edit_history_select is not the one policy, or has lost its money arm';
  END IF;
  IF to_regprocedure('public.fn_edit_history_stamp()') IS NOT NULL
     AND COALESCE(obj_description(to_regprocedure('public.fn_edit_history_stamp()'), 'pg_proc'), '') NOT LIKE '0140:%' THEN
    RAISE EXCEPTION '0140 refused: public.fn_edit_history_stamp exists and this file did not make it';
  END IF;
  FOREACH v_qual IN ARRAY ARRAY['my_turn_changes(uuid)', 'project_last_activity(uuid[])',
                                 'fn_edit_history_carries_budget_total(jsonb)'] LOOP
    IF to_regprocedure('public.' || v_qual) IS NOT NULL
       AND COALESCE(obj_description(to_regprocedure('public.' || v_qual), 'pg_proc'), '') NOT LIKE '0140:%' THEN
      RAISE EXCEPTION '0140 refused: public.% exists and this file did not make it', v_qual;
    END IF;
  END LOOP;
  IF to_regprocedure('public.can_access_project_legal(uuid)') IS NULL THEN
    RAISE EXCEPTION '0140 refused: can_access_project_legal (0092) is missing';
  END IF;
END $$;

-- §1 The two marks -----------------------------------------------------------------
ALTER TABLE public.edit_history ADD COLUMN IF NOT EXISTS via text;
ALTER TABLE public.edit_history ADD COLUMN IF NOT EXISTS turn_id uuid;
ALTER TABLE public.edit_history DROP CONSTRAINT IF EXISTS edit_history_via_chk;
ALTER TABLE public.edit_history
  ADD CONSTRAINT edit_history_via_chk CHECK (via IN ('app', 'assistant', 'assistant_slack', 'scheduled', 'system'));
CREATE INDEX IF NOT EXISTS edit_history_turn_idx ON public.edit_history (turn_id) WHERE turn_id IS NOT NULL;

COMMENT ON COLUMN public.edit_history.via IS
  '0140: where the change came from: app (a person), assistant (the assistant in the app, for that person), '
  'assistant_slack (the assistant in Slack, for that person), scheduled (a scheduled job, no person), system (no '
  'person, no mark). Stamped by trg_edit_history_stamp; NULL on rows written before 0140.';
COMMENT ON COLUMN public.edit_history.turn_id IS
  '0140: the assistant request that made the change (wilson.turn_id or the x-wilson-turn header, when it is a uuid). '
  'Undo of a request reads these rows through my_turn_changes.';

-- §2 The kinds history admits --------------------------------------------------------
ALTER TABLE public.edit_history DROP CONSTRAINT IF EXISTS edit_history_entity_type_check;
ALTER TABLE public.edit_history
  ADD CONSTRAINT edit_history_entity_type_check CHECK (entity_type IN (
    'projects','phases','assets','tasks','files',
    'comments','rate_cards','rate_card_entries',
    'asset_versions','task_dependencies','phase_dependencies','task_links',
    'ingestion_runs','ingestion_chunks',
    -- 0140
    'scenes','shots','levels','experiences','milestones','task_items',
    'clients','client_links','project_links','project_deals','project_payments',
    'project_notes','client_notes','company_notes','slack_channel_links'));

-- §3 The resolver: 0108's body, one arm more ------------------------------------------
CREATE OR REPLACE FUNCTION public.edit_history_project_of(p_entity_type text, p_row jsonb)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_project uuid;
BEGIN
  IF p_row IS NULL THEN
    RETURN NULL;
  END IF;
  CASE p_entity_type
    WHEN 'projects' THEN
      v_project := public.fn_try_uuid(p_row ->> 'id');
    WHEN 'phases', 'assets', 'tasks', 'files', 'ingestion_runs' THEN
      v_project := public.fn_try_uuid(p_row ->> 'project_id');
    -- 0140: the kinds that carry their own project_id.
    WHEN 'scenes', 'shots', 'levels', 'experiences', 'milestones', 'task_items',
         'project_links', 'project_deals', 'project_payments', 'project_notes', 'slack_channel_links' THEN
      v_project := public.fn_try_uuid(p_row ->> 'project_id');
    WHEN 'comments' THEN
      v_project := public.fn_comment_project_id(p_row ->> 'entity_type', public.fn_try_uuid(p_row ->> 'entity_id'));
      -- comments carry no foreign key to their subject, so one outlives a
      -- deleted subject; if the id is created again, the row now holding it
      -- is not the comment's subject. A subject deleted after the comment
      -- was first written leaves the comment to no project (review round 2).
      IF v_project IS NOT NULL AND EXISTS (
           SELECT 1 FROM public.edit_history s
            WHERE s.entity_type = CASE p_row ->> 'entity_type' WHEN 'project' THEN 'projects' WHEN 'phase' THEN 'phases'
                                                               WHEN 'asset' THEN 'assets' WHEN 'task' THEN 'tasks' END
              AND s.entity_id = public.fn_try_uuid(p_row ->> 'entity_id') AND s.action = 'delete'
              AND s.id > (SELECT min(c.id) FROM public.edit_history c
                           WHERE c.entity_type = 'comments' AND c.entity_id = public.fn_try_uuid(p_row ->> 'id'))) THEN
        v_project := NULL;
      END IF;
    WHEN 'asset_versions' THEN
      SELECT a.project_id INTO v_project FROM public.assets a
       WHERE a.id = public.fn_try_uuid(p_row ->> 'asset_id');
    WHEN 'task_links' THEN
      SELECT t.project_id INTO v_project FROM public.tasks t
       WHERE t.id = public.fn_try_uuid(p_row ->> 'task_id');
    WHEN 'ingestion_chunks' THEN
      SELECT r.project_id INTO v_project FROM public.ingestion_runs r
       WHERE r.id = public.fn_try_uuid(p_row ->> 'run_id');
    WHEN 'task_dependencies' THEN
      SELECT a.project_id INTO v_project
        FROM public.tasks a JOIN public.tasks b ON b.project_id = a.project_id
       WHERE a.id = public.fn_try_uuid(p_row ->> 'predecessor_id')
         AND b.id = public.fn_try_uuid(p_row ->> 'successor_id');
    WHEN 'phase_dependencies' THEN
      SELECT a.project_id INTO v_project
        FROM public.phases a JOIN public.phases b ON b.project_id = a.project_id
       WHERE a.id = public.fn_try_uuid(p_row ->> 'predecessor_id')
         AND b.id = public.fn_try_uuid(p_row ->> 'successor_id');
    ELSE
      v_project := NULL;  -- rate_cards, rate_card_entries, and anything else (0140: clients, client_links,
                          -- client_notes and company_notes are the company's, not a project's)
  END CASE;
  RETURN v_project;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.edit_history_project_of(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.edit_history_project_of(text, jsonb) TO service_role;

COMMENT ON FUNCTION public.edit_history_project_of(text, jsonb) IS
  '0108; 0140: the project a row of an edit-history kind belongs to: projects by id; phases, assets, tasks, files and ingestion_runs by project_id; (0140) scenes, shots, levels, experiences, milestones, task_items, project_links, project_deals, project_payments, project_notes and slack_channel_links by their own project_id; comments through fn_comment_project_id; asset_versions, task_links and ingestion_chunks through their parent as it is now; a task or phase dependency only when both endpoints sit in one project; rate cards, clients, client links, client notes, company notes and any other type NULL; any error NULL. Called by fn_edit_history_capture for both sides of a change. DEFINER; no client role executes it.';

-- §4 The stamp ---------------------------------------------------------------------------
-- Whether a projects history diff carries the old Budget amount: an update's own key, or a create's "new" or a
-- delete's "old" row (the recorder strips NULLs, so a row without an amount does not carry it).
CREATE OR REPLACE FUNCTION public.fn_edit_history_carries_budget_total(p_diff jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT COALESCE(
           jsonb_typeof(p_diff) = 'object'
       AND (p_diff ? 'budget_total'
            OR (jsonb_typeof(p_diff -> 'new') = 'object' AND (p_diff -> 'new') ? 'budget_total')
            OR (jsonb_typeof(p_diff -> 'old') = 'object' AND (p_diff -> 'old') ? 'budget_total')),
         false);
$$;
REVOKE EXECUTE ON FUNCTION public.fn_edit_history_carries_budget_total(jsonb) FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.fn_edit_history_carries_budget_total(jsonb) IS
  '0140: whether a projects edit-history diff carries budget_total (an update''s key, a create''s new row or a '
  'delete''s old row). Used by fn_edit_history_stamp and 0140''s one-time flagging. No client role executes it.';

-- SECURITY INVOKER: it reads two settings and the request's headers and writes only the row being inserted. No
-- client may insert into edit_history; the recorder (a definer) does.
CREATE OR REPLACE FUNCTION public.fn_edit_history_stamp()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_surface text;
  v_turn    text;
  v_headers text;
BEGIN
  -- (a) A project's sales record is money, and so is the old Budget amount on the project row: the policy's money
  --     arm decides who reads their history.
  IF NEW.entity_type IN ('project_deals', 'project_payments', 'project_notes', 'slack_channel_links')
     OR (NEW.entity_type = 'projects' AND public.fn_edit_history_carries_budget_total(NEW.diff)) THEN
    NEW.is_financial := true;
  END IF;
  -- (b) The mark. Settings first (a direct connection), then the request's headers (PostgREST).
  BEGIN
    v_surface := NULLIF(current_setting('wilson.surface', true), '');
    v_turn    := NULLIF(current_setting('wilson.turn_id', true), '');
    IF v_surface IS NULL AND v_turn IS NULL THEN
      v_headers := NULLIF(current_setting('request.headers', true), '');
      IF v_headers IS NOT NULL THEN
        v_surface := NULLIF(v_headers::jsonb ->> 'x-wilson-surface', '');
        v_turn    := NULLIF(v_headers::jsonb ->> 'x-wilson-turn', '');
      END IF;
    END IF;
    NEW.via := CASE
                 WHEN NEW.actor_user_id IS NOT NULL THEN
                   CASE WHEN v_surface IN ('assistant', 'assistant_slack') THEN v_surface ELSE 'app' END
                 WHEN v_surface = 'scheduled' THEN 'scheduled'
                 ELSE 'system'
               END;
    NEW.turn_id := public.fn_try_uuid(v_turn);
  EXCEPTION WHEN OTHERS THEN
    NEW.via := CASE WHEN NEW.actor_user_id IS NOT NULL THEN 'app' ELSE 'system' END;
    NEW.turn_id := NULL;
  END;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_edit_history_stamp() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_edit_history_stamp ON public.edit_history;
CREATE TRIGGER trg_edit_history_stamp
  BEFORE INSERT ON public.edit_history
  FOR EACH ROW EXECUTE FUNCTION public.fn_edit_history_stamp();

COMMENT ON FUNCTION public.fn_edit_history_stamp() IS
  '0140: BEFORE INSERT on edit_history (after trg_edit_history_money, by name). A row of project_deals, '
  'project_payments, project_notes or slack_channel_links, and a projects row carrying budget_total, is money '
  '(is_financial true), so edit_history_select''s money arm decides who reads it. via and turn_id from wilson.surface / wilson.turn_id, else the request headers '
  'x-wilson-surface / x-wilson-turn: with a person, assistant or assistant_slack when so marked, else app; with no '
  'person, scheduled when so marked, else system. A turn id that is not a uuid is dropped; any error leaves app or '
  'system and never costs the row.';

-- §4c The old Budget amount in the history already written ---------------------------------
-- Her answer makes budget_total money; until now every company manager read the projects rows that carry it, for
-- 90 days. One UPDATE of the flag, nothing else: no value is changed, the rows only narrow to the money rule.
UPDATE public.edit_history h
   SET is_financial = true
 WHERE h.entity_type = 'projects'
   AND NOT h.is_financial
   AND public.fn_edit_history_carries_budget_total(h.diff);

-- §5 History for six more kinds ------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['scenes', 'shots', 'levels', 'experiences', 'milestones', 'task_items'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_edit_history ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_edit_history AFTER INSERT OR UPDATE OR DELETE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_edit_history_capture()', t, t);
  END LOOP;
END $$;

-- §6 Who made it, stamped by the database ------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['scenes', 'shots', 'levels', 'experiences', 'milestones'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_audit ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_audit BEFORE INSERT OR UPDATE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_audit_touch()', t, t);
  END LOOP;
END $$;

-- §7 A person's own request, for Undo -----------------------------------------------------
-- A definer: History is closed to basic users by edit_history_select, and a person must still be able to take back
-- what the assistant did for them. It returns only rows whose actor is the caller, in the caller's company while they
-- are an active member, and only where the caller may STILL read the thing (an update's old side was often written by
-- someone else): a live project they can see, and for a money row the money rule, as edit_history_select reads it;
-- or a company-level thing they may still read. The client arms name tables and functions of the later steps
-- (0141, 0143): PL/pgSQL plans a statement when it first runs, and a row of those kinds exists only once its table
-- does.
CREATE OR REPLACE FUNCTION public.my_turn_changes(p_turn_id uuid)
RETURNS TABLE (
  id          bigint,
  entity_type text,
  entity_id   uuid,
  action      text,
  diff        jsonb,
  project_id  uuid,
  created_at  timestamptz,
  via         text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_ws     uuid := public.current_workspace_id();
  v_me     uuid := auth.uid();
  r        record;
  v_ok     boolean;
  v_client uuid;
  v_kind   text;
BEGIN
  IF p_turn_id IS NULL OR v_me IS NULL OR v_ws IS NULL OR NOT public.has_active_membership(v_ws) THEN
    RETURN;
  END IF;
  FOR r IN
    SELECT h.id AS h_id, h.entity_type AS h_type, h.entity_id AS h_entity, h.action AS h_action, h.diff AS h_diff,
           h.project_id AS h_project, h.created_at AS h_at, h.via AS h_via, h.is_financial AS h_money,
           h.is_legal AS h_legal
      FROM public.edit_history h
     WHERE h.turn_id = p_turn_id
       AND h.actor_user_id = v_me
       AND h.workspace_id = v_ws
     ORDER BY h.id
  LOOP
    v_ok := false;
    v_client := NULL;
    v_kind := NULL;
    IF r.h_project IS NOT NULL THEN
      v_ok := EXISTS (SELECT 1 FROM public.projects p
                       WHERE p.id = r.h_project
                         AND p.workspace_id = v_ws
                         AND p.deleted_at IS NULL
                         AND public.passes_project_privacy(p.id));
      IF v_ok AND r.h_money THEN
        v_ok := COALESCE(public.can_access_project_money(r.h_project), false)
             OR (r.h_legal AND COALESCE(public.can_access_project_legal(r.h_project), false));
      END IF;
    ELSIF r.h_type = 'company_notes' THEN
      v_ok := public.is_live_workspace_admin_or_manager(v_ws);
    ELSIF r.h_type = 'slack_channel_links' THEN
      v_ok := public.is_live_workspace_admin(v_ws);  -- a client's channel link; a project's has its project
    ELSIF r.h_type = 'clients' THEN
      v_client := r.h_entity;
    ELSIF r.h_type = 'client_links' THEN
      v_client := public.fn_try_uuid(COALESCE(r.h_diff -> 'new' ->> 'client_id', r.h_diff -> 'old' ->> 'client_id'));
      IF v_client IS NULL THEN
        SELECT l.client_id INTO v_client FROM public.client_links l WHERE l.id = r.h_entity;
      END IF;
    ELSIF r.h_type = 'client_notes' THEN
      v_client := public.fn_try_uuid(COALESCE(r.h_diff -> 'new' ->> 'client_id', r.h_diff -> 'old' ->> 'client_id'));
      v_kind := COALESCE(r.h_diff -> 'new' ->> 'kind', r.h_diff -> 'old' ->> 'kind');
      IF v_client IS NULL OR v_kind IS NULL THEN
        SELECT n.client_id, n.kind INTO v_client, v_kind FROM public.client_notes n WHERE n.id = r.h_entity;
      END IF;
    END IF;
    IF r.h_type IN ('clients', 'client_links') AND v_client IS NOT NULL THEN
      -- The client's audience; an admin also for a client in the Trash (to take back a trashing).
      v_ok := COALESCE(public.can_access_client(v_client), false)
           OR (public.is_live_workspace_admin(v_ws)
               AND EXISTS (SELECT 1 FROM public.clients c WHERE c.id = v_client AND c.workspace_id = v_ws));
    ELSIF r.h_type = 'client_notes' AND v_client IS NOT NULL AND v_kind IS NOT NULL THEN
      v_ok := COALESCE(public.can_access_client_notes(v_client, v_kind), false);
    END IF;
    IF v_ok THEN
      id := r.h_id;
      entity_type := r.h_type;
      entity_id := r.h_entity;
      action := r.h_action;
      diff := r.h_diff;
      project_id := r.h_project;
      created_at := r.h_at;
      via := r.h_via;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.my_turn_changes(uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.my_turn_changes(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.my_turn_changes(uuid) IS
  '0140: the caller''s own edit_history rows of one assistant request (turn_id), oldest first: actor = the caller, the '
  'caller''s company while an active member, and only where the caller may still read the thing: a live project they '
  'can see (and the money rule for a money row, the Legal gate for a Legal file''s), the company notes (admins and '
  'company managers), a client, its links and notes (the client''s rules; an admin also in the Trash), a client''s '
  'channel link (admins). For Undo; it shows nothing the caller did not write. DEFINER, search_path pinned.';

-- §8 The last change on a project, for Quiet ------------------------------------------------
-- A definer: it reads every person's history of the project, which a project's manager whose company role is user
-- may not read, and hands back one time and nothing else, only for projects the caller passes the money rule on.
-- Scheduled and system writes are not activity; rows from before 0140 (no mark) are. With no history left (it is kept
-- 90 days), the project row's own updated_at. The server (service_role) gets every project it names.
CREATE INDEX IF NOT EXISTS edit_history_project_time_idx
  ON public.edit_history (project_id, created_at DESC) WHERE project_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.project_last_activity(p_projects uuid[])
RETURNS TABLE (project_id uuid, last_change_at timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_server boolean := current_setting('role', true) = 'service_role';
BEGIN
  IF p_projects IS NULL THEN
    RETURN;
  END IF;
  IF cardinality(p_projects) > 500 THEN
    RAISE EXCEPTION 'project_last_activity takes at most 500 projects at a time' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT p.id,
           COALESCE((SELECT max(h.created_at) FROM public.edit_history h
                      WHERE h.project_id = p.id
                        AND (h.via IS NULL OR h.via IN ('app', 'assistant', 'assistant_slack'))),
                    p.updated_at)
      FROM public.projects p
     WHERE p.id = ANY (p_projects)
       AND p.deleted_at IS NULL
       AND (v_server OR public.can_access_project_deal(p.id));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.project_last_activity(uuid[]) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.project_last_activity(uuid[]) TO authenticated, service_role;

COMMENT ON FUNCTION public.project_last_activity(uuid[]) IS
  '0140: for Quiet: one row per named live project the caller passes the money rule on (can_access_project_deal; the '
  'server, every one), with the time of its last change by a person or the assistant (edit_history; scheduled and '
  'system writes do not count), else the project row''s updated_at. Only a time leaves. At most 500 projects a call.';

-- §9 Post-conditions -------------------------------------------------------------------------
DO $$
DECLARE
  v_def   text;
  v_name  text;
  v_n     int;
BEGIN
  -- The kinds, both ways: every old name still admitted, every new one admitted, nothing else.
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = 'public.edit_history'::regclass AND conname = 'edit_history_entity_type_check';
  FOREACH v_name IN ARRAY ARRAY['projects','phases','assets','tasks','files','comments','rate_cards',
      'rate_card_entries','asset_versions','task_dependencies','phase_dependencies','task_links','ingestion_runs',
      'ingestion_chunks','scenes','shots','levels','experiences','milestones','task_items','clients','client_links',
      'project_links','project_deals','project_payments','project_notes','client_notes','company_notes',
      'slack_channel_links'] LOOP
    IF v_def IS NULL OR position(quote_literal(v_name) || '::text' IN v_def) = 0 THEN
      RAISE EXCEPTION '0140 post-condition failed: the kinds check does not admit %', v_name;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM regexp_matches(v_def, '''[a-z_]+''::text', 'g')) <> 29 THEN
    RAISE EXCEPTION '0140 post-condition failed: the kinds check admits other than the 29 names';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.edit_history'::regclass AND contype = 'c'
         AND pg_get_constraintdef(oid) ILIKE '%entity_type%') <> 1 THEN
    RAISE EXCEPTION '0140 post-condition failed: more than one check names entity_type';
  END IF;
  -- The marks.
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = 'public.edit_history'::regclass AND conname = 'edit_history_via_chk';
  IF v_def IS NULL OR (SELECT count(*) FROM regexp_matches(v_def, '''[a-z_]+''::text', 'g')) <> 5 THEN
    RAISE EXCEPTION '0140 post-condition failed: edit_history_via_chk is missing or not the five values';
  END IF;
  -- The resolver is this file's; the recorder and the money stamp are untouched.
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
       WHERE oid = 'public.edit_history_project_of(text,jsonb)'::regprocedure) <> 'dfa33fd4477a26052d42dc997bf06b96' THEN
    RAISE EXCEPTION '0140 post-condition failed: edit_history_project_of is not this file''s body';
  END IF;
  IF (SELECT md5(replace(prosrc, chr(13), '')) FROM pg_proc
       WHERE oid = 'public.fn_edit_history_capture()'::regprocedure) <> 'b988b1556527e363f8e032fd4587b911' THEN
    RAISE EXCEPTION '0140 post-condition failed: fn_edit_history_capture changed';
  END IF;
  -- The stamp runs before every insert, after the money trigger.
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.edit_history'::regclass
                  AND tgname = 'trg_edit_history_stamp' AND tgenabled = 'O' AND tgtype = 7
                  AND tgfoid = 'public.fn_edit_history_stamp()'::regprocedure) THEN
    RAISE EXCEPTION '0140 post-condition failed: trg_edit_history_stamp is not BEFORE INSERT FOR EACH ROW';
  END IF;
  -- The recorder on exactly the twenty tables; the stamp of who made it on the five.
  SELECT count(*) INTO v_n FROM pg_trigger WHERE NOT tgisinternal
     AND tgfoid = 'public.fn_edit_history_capture()'::regprocedure;
  IF v_n <> 20 THEN
    RAISE EXCEPTION '0140 post-condition failed: fn_edit_history_capture is on % tables, not 20', v_n;
  END IF;
  SELECT count(*) INTO v_n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
   WHERE NOT t.tgisinternal AND t.tgfoid = 'public.fn_audit_touch()'::regprocedure
     AND c.relname IN ('scenes', 'shots', 'levels', 'experiences', 'milestones');
  IF v_n <> 5 THEN
    RAISE EXCEPTION '0140 post-condition failed: fn_audit_touch is on % of the five tables', v_n;
  END IF;
  -- my_turn_changes: a definer, search_path pinned, authenticated only among the client roles.
  IF NOT (SELECT prosecdef AND 'search_path=public' = ANY (proconfig) FROM pg_proc
           WHERE oid = 'public.my_turn_changes(uuid)'::regprocedure)
     OR has_function_privilege('anon', 'public.my_turn_changes(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.my_turn_changes(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0140 post-condition failed: my_turn_changes grants or settings';
  END IF;
  IF has_function_privilege('authenticated', 'public.fn_edit_history_stamp()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.edit_history_project_of(text,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_edit_history_carries_budget_total(jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION '0140 post-condition failed: a client role may execute the stamp, the resolver or its test';
  END IF;
  IF NOT (SELECT prosecdef AND 'search_path=public' = ANY (proconfig) FROM pg_proc
           WHERE oid = 'public.project_last_activity(uuid[])'::regprocedure)
     OR has_function_privilege('anon', 'public.project_last_activity(uuid[])', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.project_last_activity(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION '0140 post-condition failed: project_last_activity grants or settings';
  END IF;
  -- No projects row that carries the old Budget amount is left outside the money rule.
  IF EXISTS (SELECT 1 FROM public.edit_history h WHERE h.entity_type = 'projects' AND NOT h.is_financial
                AND public.fn_edit_history_carries_budget_total(h.diff)) THEN
    RAISE EXCEPTION '0140 post-condition failed: a projects history row carrying budget_total is not flagged as money';
  END IF;
END $$;
