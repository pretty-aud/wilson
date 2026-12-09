-- =============================================================================
-- 0142_workspace_table_views.sql — the assistant, clients and Pipeline, step C (its second file): saved views of the
-- Pipeline and Clients tables.
-- (Amendments A.2: read by everyone who may open the Pipeline tab; made, changed and removed by admins and company
--  managers. The shape and rules of table_views (0098), with no project.)
--
-- WHAT THIS CHANGES
-- -----------------
--   §1  workspace_table_views: one row per saved view of a company-level table (pipeline, clients): name, position,
--       config (an object, at most 32 KB), and a revision from its own sequence (a new one on insert and on every
--       change of config; a rename or a reorder keeps it). At most 200 views per table per company.
--   §2  The policies: read = can_open_pipeline(); write = a live admin or company manager
--       (is_live_workspace_admin_or_manager). The company is the caller's own.
--   §3  reorder_workspace_table_views(table_key, ids): the order of one table's views (0098's reorder_table_views).
--   Not in history (a view is a preference, not a record); ids-only live events on the pipeline topic.
--
-- One transaction, re-runnable, no enum. Suite 144_workspace_table_views.sql; RLS_TABLES gains it.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  v_name text;
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0142 refused: % does not bypass row security', current_user;
  END IF;
  IF to_regprocedure('public.fn_sales_thin_broadcast()') IS NULL OR to_regprocedure('public.can_open_pipeline()') IS NULL THEN
    RAISE EXCEPTION '0142 refused: 0139 and 0141 must be applied first';
  END IF;
  IF to_regclass('public.workspace_table_views') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.workspace_table_views')
                      AND conname = 'workspace_table_views_table_key_chk') THEN
    RAISE EXCEPTION '0142 refused: a table public.workspace_table_views exists that this file did not make';
  END IF;
  FOREACH v_name IN ARRAY ARRAY['fn_workspace_table_views_pin()', 'fn_workspace_table_views_cap()',
                                 'reorder_workspace_table_views(text,uuid[])'] LOOP
    IF to_regprocedure('public.' || v_name) IS NOT NULL
       AND COALESCE(obj_description(to_regprocedure('public.' || v_name), 'pg_proc'), '') NOT LIKE '0142:%' THEN
      RAISE EXCEPTION '0142 refused: public.% exists and this file did not make it', v_name;
    END IF;
  END LOOP;
END $$;

-- §1 The table -----------------------------------------------------------------------
-- One sequence for every view's revision: a view removed and made again with its id (an undo) takes a number no view
-- ever had, so a change made from the old row can never save over the new one (0098's reasoning).
CREATE SEQUENCE IF NOT EXISTS public.workspace_table_views_revision_seq AS bigint;

CREATE TABLE IF NOT EXISTS public.workspace_table_views (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL DEFAULT public.current_workspace_id() REFERENCES public.workspaces(id) ON DELETE CASCADE,
  table_key    text NOT NULL,
  name         text NOT NULL,
  position     integer NOT NULL DEFAULT 0,
  revision     bigint NOT NULL DEFAULT 0,
  revised_by   uuid,
  config       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  CONSTRAINT workspace_table_views_table_key_chk CHECK (table_key IN ('pipeline', 'clients')),
  CONSTRAINT workspace_table_views_name_chk
    CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80 AND name !~ '[[:cntrl:]]'),
  CONSTRAINT workspace_table_views_position_chk CHECK (position >= 0),
  CONSTRAINT workspace_table_views_config_chk
    CHECK (jsonb_typeof(config) = 'object' AND octet_length(config::text) <= 32768)
);
CREATE INDEX IF NOT EXISTS workspace_table_views_table_idx
  ON public.workspace_table_views (workspace_id, table_key, position, created_at, id);

-- At most 200 views per table per company, counted under a lock so two saves cannot both pass at 199.
CREATE OR REPLACE FUNCTION public.fn_workspace_table_views_cap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_n int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('workspace_table_views:' || NEW.workspace_id::text || ':' || NEW.table_key, 0));
  SELECT count(*) INTO v_n FROM public.workspace_table_views
   WHERE workspace_id = NEW.workspace_id AND table_key = NEW.table_key;
  IF v_n >= 200 THEN
    RAISE EXCEPTION 'The company''s % table holds at most 200 saved views.', initcap(NEW.table_key) USING ERRCODE = '54000';
  END IF;
  RETURN NEW;
END;
$$;

-- The stamps a writer cannot send, and the revision: a new one on insert and on every change of config.
CREATE OR REPLACE FUNCTION public.fn_workspace_table_views_pin()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_me IS NOT NULL THEN
      NEW.created_by := v_me;
      NEW.updated_by := v_me;
      NEW.created_at := now();
      NEW.updated_at := now();
    END IF;
    NEW.revision   := nextval('public.workspace_table_views_revision_seq');
    NEW.revised_by := v_me;
  ELSE
    NEW.created_by := OLD.created_by;
    NEW.created_at := OLD.created_at;
    IF NEW.config IS DISTINCT FROM OLD.config THEN
      NEW.revision   := nextval('public.workspace_table_views_revision_seq');
      NEW.revised_by := v_me;
    ELSE
      NEW.revision   := OLD.revision;
      NEW.revised_by := OLD.revised_by;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.fn_workspace_table_views_cap() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fn_workspace_table_views_pin() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_workspace_table_views_audit ON public.workspace_table_views;
CREATE TRIGGER trg_workspace_table_views_audit BEFORE INSERT OR UPDATE ON public.workspace_table_views
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_touch();
DROP TRIGGER IF EXISTS trg_workspace_table_views_cap ON public.workspace_table_views;
CREATE TRIGGER trg_workspace_table_views_cap BEFORE INSERT ON public.workspace_table_views
  FOR EACH ROW EXECUTE FUNCTION public.fn_workspace_table_views_cap();
DROP TRIGGER IF EXISTS trg_workspace_table_views_pin ON public.workspace_table_views;
CREATE TRIGGER trg_workspace_table_views_pin BEFORE INSERT OR UPDATE ON public.workspace_table_views
  FOR EACH ROW EXECUTE FUNCTION public.fn_workspace_table_views_pin();
DROP TRIGGER IF EXISTS trg_workspace_table_views_broadcast ON public.workspace_table_views;
CREATE TRIGGER trg_workspace_table_views_broadcast AFTER INSERT OR UPDATE OR DELETE ON public.workspace_table_views
  FOR EACH ROW EXECUTE FUNCTION public.fn_sales_thin_broadcast();

ALTER TABLE public.workspace_table_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_table_views FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.workspace_table_views FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.workspace_table_views TO authenticated;
GRANT INSERT (id, table_key, name, position, config) ON public.workspace_table_views TO authenticated;
GRANT UPDATE (name, position, config) ON public.workspace_table_views TO authenticated;
GRANT ALL ON public.workspace_table_views TO service_role;
REVOKE ALL ON SEQUENCE public.workspace_table_views_revision_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SEQUENCE public.workspace_table_views_revision_seq TO authenticated, service_role;

COMMENT ON TABLE public.workspace_table_views IS
  '0142: saved views of the company-level tables (pipeline, clients), the shape of table_views (0098) with no project. '
  'Read by the Pipeline audience (can_open_pipeline); made, changed and removed by live admins and company managers. '
  'revision from workspace_table_views_revision_seq on insert and every change of config. At most 200 per table.';
COMMENT ON FUNCTION public.fn_workspace_table_views_pin() IS
  '0142: BEFORE INSERT OR UPDATE on workspace_table_views: the stamps from auth.uid(), created_* kept, and a new '
  'revision on insert and on every change of config (a rename or a reorder keeps it).';
COMMENT ON FUNCTION public.fn_workspace_table_views_cap() IS
  '0142: BEFORE INSERT on workspace_table_views: at most 200 views per table per company (54000), under a lock.';

-- §2 The policies --------------------------------------------------------------------
DROP POLICY IF EXISTS workspace_table_views_select ON public.workspace_table_views;
CREATE POLICY workspace_table_views_select ON public.workspace_table_views FOR SELECT TO authenticated USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.can_open_pipeline()));
DROP POLICY IF EXISTS workspace_table_views_insert ON public.workspace_table_views;
CREATE POLICY workspace_table_views_insert ON public.workspace_table_views FOR INSERT TO authenticated WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin_or_manager(public.current_workspace_id())));
DROP POLICY IF EXISTS workspace_table_views_update ON public.workspace_table_views;
CREATE POLICY workspace_table_views_update ON public.workspace_table_views FOR UPDATE TO authenticated
  USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin_or_manager(public.current_workspace_id())))
  WITH CHECK (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin_or_manager(public.current_workspace_id())));
DROP POLICY IF EXISTS workspace_table_views_delete ON public.workspace_table_views;
CREATE POLICY workspace_table_views_delete ON public.workspace_table_views FOR DELETE TO authenticated USING (
      workspace_id = public.current_workspace_id()
  AND (SELECT public.has_active_membership(public.current_workspace_id()))
  AND (SELECT public.is_live_workspace_admin_or_manager(public.current_workspace_id())));

-- §3 The order of one table's views (0098's reorder_table_views, for the company) ----------------------
CREATE OR REPLACE FUNCTION public.reorder_workspace_table_views(p_table_key text, p_ids uuid[])
RETURNS SETOF public.workspace_table_views
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF p_table_key IS NULL OR p_table_key NOT IN ('pipeline', 'clients') THEN
    RAISE EXCEPTION 'reorder_workspace_table_views: % is not a table with company views (pipeline, clients)', p_table_key
      USING ERRCODE = '22023';
  END IF;
  IF p_ids IS NULL THEN
    RETURN;
  END IF;
  IF array_position(p_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'reorder_workspace_table_views: a view id is empty' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_ids) <> (SELECT count(DISTINCT x) FROM unnest(p_ids) AS x) THEN
    RAISE EXCEPTION 'reorder_workspace_table_views: a view is named twice' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH named AS (
    SELECT o.id, o.ord FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
  ), ranked AS (
    SELECT v.id,
           (row_number() OVER (ORDER BY (n.ord IS NULL), n.ord, v.position, v.created_at, v.id) - 1)::int AS np
      FROM public.workspace_table_views v
      LEFT JOIN named n ON n.id = v.id
     WHERE v.workspace_id = public.current_workspace_id() AND v.table_key = p_table_key
  )
  UPDATE public.workspace_table_views v
     SET position = r.np
    FROM ranked r
   WHERE v.id = r.id AND v.position IS DISTINCT FROM r.np
  RETURNING v.*;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reorder_workspace_table_views(text, uuid[]) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.reorder_workspace_table_views(text, uuid[]) TO authenticated, service_role;
COMMENT ON FUNCTION public.reorder_workspace_table_views(text, uuid[]) IS
  '0142: puts one company table''s views in the given order (the rest after, as they were); returns the rows it moved; '
  'a reorder never makes a new revision. SECURITY INVOKER: the update policy decides who may.';

-- §4 Post-conditions -------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.workspace_table_views'::regclass) THEN
    RAISE EXCEPTION '0142 post-condition failed: row security is not forced';
  END IF;
  IF (SELECT string_agg(policyname, ',' ORDER BY policyname) FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'workspace_table_views')
       IS DISTINCT FROM 'workspace_table_views_delete,workspace_table_views_insert,workspace_table_views_select,workspace_table_views_update' THEN
    RAISE EXCEPTION '0142 post-condition failed: the policies are not exactly the four';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'workspace_table_views'
              AND (permissive <> 'PERMISSIVE' OR (cmd = 'UPDATE' AND qual IS DISTINCT FROM with_check))) THEN
    RAISE EXCEPTION '0142 post-condition failed: a restrictive policy, or an update policy whose two sides differ';
  END IF;
  IF has_table_privilege('anon', 'public.workspace_table_views', 'SELECT')
     OR has_column_privilege('authenticated', 'public.workspace_table_views', 'revision', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.workspace_table_views', 'workspace_id', 'INSERT')
     OR has_column_privilege('authenticated', 'public.workspace_table_views', 'table_key', 'UPDATE')
     OR NOT has_sequence_privilege('authenticated', 'public.workspace_table_views_revision_seq', 'USAGE')
     OR has_sequence_privilege('authenticated', 'public.workspace_table_views_revision_seq', 'UPDATE') THEN
    RAISE EXCEPTION '0142 post-condition failed: the grants';
  END IF;
END $$;
