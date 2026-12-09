-- =============================================================================
-- 0143_project_deals.sql — the assistant, clients and Pipeline, step D: a project's deal, its payments and its links,
-- and the old Budget amount copied into the bid budget.
-- (Her answers of 2026-12-09: Q1 "Today's budget rule"; Q2 and its follow-ups: two numbers, the bid budget and the
--  actual budget, typed, with R.A.B.B.I.T.'s figures beside them; the old Budget amount is money; Q6 currency per
--  project; Q13 removing a payment or a link is an edit; Q15 Outstanding never negative. Amendments A and B.)
--
-- WHAT THIS CHANGES
-- -----------------
--   §1  project_deals: one row per project: bid_budget, actual_budget, award_chance. Read, made, changed and removed
--       only by the project's money audience (can_access_project_deal), on a project they can see (the hop). No
--       currency: the project's budget_currency. A personal space has none.
--   §2  project_payments: a project's payment schedule (label, amount, due, invoiced on, paid on). The same rule. A
--       removed payment is an ordinary DELETE: history keeps it 90 days and Undo puts it back.
--   §3  project_links: a project's links. Read by everyone who can open the project; made, changed and removed by its
--       money audience.
--   §4  A project that gets a stage gets its deal row (empty) if it has none, so the Pipeline is the deal rows a
--       person can read; the projects already given a stage since 0141 get theirs now.
--   §5  The copy (amendments B.6): every project with an old Budget amount gets a deal whose bid_budget is that amount.
--       An INSERT into the new table: no project row changes, no value is lost. A personal space is skipped (it has
--       none on dev; the pre-flight counts them). budget_total stays on the row until step I.
--   History records the three tables (0140 admits them; the deals and payments rows are money there), and each sends
--   ids-only live events (fn_sales_thin_broadcast, 0141).
--
-- One transaction, re-runnable, no enum. Suite 145_project_deals.sql (project_payments and project_links COVERED_BY
-- it); RLS_TABLES gains project_deals.
-- =============================================================================

SET LOCAL lock_timeout = '4s';

-- §0 Pre-flight -----------------------------------------------------------------
DO $$
DECLARE
  v_def  text;
  v_name text;
BEGIN
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION '0143 refused: % does not bypass row security', current_user;
  END IF;
  IF to_regprocedure('public.fn_sales_thin_broadcast()') IS NULL OR to_regclass('public.clients') IS NULL THEN
    RAISE EXCEPTION '0143 refused: 0141 must be applied first';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = 'public.edit_history'::regclass AND conname = 'edit_history_entity_type_check';
  IF position('''project_deals''::text' IN v_def) = 0 OR position('''project_payments''::text' IN v_def) = 0
     OR position('''project_links''::text' IN v_def) = 0 THEN
    RAISE EXCEPTION '0143 refused: the history kinds check does not admit the three tables';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.projects'::regclass AND contype = 'u'
                  AND pg_get_constraintdef(oid) = 'UNIQUE (id, workspace_id)') THEN
    RAISE EXCEPTION '0143 refused: projects has no (id, workspace_id) key for the composite foreign keys';
  END IF;
  -- The copy keeps every value: an amount the bid budget cannot hold stops the file instead of being dropped.
  IF EXISTS (SELECT 1 FROM public.projects WHERE budget_total IS NOT NULL AND (budget_total < 0 OR budget_total >= 1e12)) THEN
    RAISE EXCEPTION '0143 refused: % project(s) hold a Budget amount below zero or of a trillion or more',
      (SELECT count(*) FROM public.projects WHERE budget_total IS NOT NULL AND (budget_total < 0 OR budget_total >= 1e12));
  END IF;
  IF EXISTS (SELECT 1 FROM public.projects WHERE budget_total IS NOT NULL AND personal_owner_id IS NOT NULL) THEN
    RAISE NOTICE '0143: % personal space(s) hold a Budget amount; a personal space gets no deal, the amount stays on its row',
      (SELECT count(*) FROM public.projects WHERE budget_total IS NOT NULL AND personal_owner_id IS NOT NULL);
  END IF;
  FOREACH v_name IN ARRAY ARRAY['project_deals', 'project_payments', 'project_links'] LOOP
    IF to_regclass('public.' || v_name) IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.' || v_name)
                        AND conname = v_name || '_project_fk') THEN
      RAISE EXCEPTION '0143 refused: a table public.% exists that this file did not make', v_name;
    END IF;
  END LOOP;
  FOREACH v_name IN ARRAY ARRAY['fn_sales_child_guard()', 'fn_projects_stage_deal_row()', 'copy_budget_totals_to_deals()'] LOOP
    IF to_regprocedure('public.' || v_name) IS NOT NULL
       AND COALESCE(obj_description(to_regprocedure('public.' || v_name), 'pg_proc'), '') NOT LIKE '0143:%' THEN
      RAISE EXCEPTION '0143 refused: public.% exists and this file did not make it', v_name;
    END IF;
  END LOOP;
END $$;

-- §1 project_deals -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_deals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL,
  workspace_id  uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  bid_budget    numeric(14,2),
  actual_budget numeric(14,2),
  award_chance  smallint,
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid,
  CONSTRAINT project_deals_project_key UNIQUE (project_id),
  CONSTRAINT project_deals_project_fk FOREIGN KEY (project_id, workspace_id)
    REFERENCES public.projects (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT project_deals_amounts_chk CHECK (COALESCE(bid_budget, 0) >= 0 AND COALESCE(actual_budget, 0) >= 0),
  CONSTRAINT project_deals_award_chk CHECK (award_chance BETWEEN 0 AND 100)
);

-- §2 project_payments ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_payments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  label        text NOT NULL DEFAULT '',
  amount       numeric(14,2) NOT NULL,
  due          date,
  invoiced_on  date,
  paid_on      date,
  sort_order   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  CONSTRAINT project_payments_project_fk FOREIGN KEY (project_id, workspace_id)
    REFERENCES public.projects (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT project_payments_amount_chk CHECK (amount >= 0),
  CONSTRAINT project_payments_label_chk CHECK (char_length(label) <= 200 AND label !~ '[[:cntrl:]]')
);
CREATE INDEX IF NOT EXISTS project_payments_project_idx ON public.project_payments (project_id, sort_order);

-- §3 project_links ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_links (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  label        text NOT NULL DEFAULT '',
  url          text NOT NULL,
  sort_order   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  CONSTRAINT project_links_project_fk FOREIGN KEY (project_id, workspace_id)
    REFERENCES public.projects (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT project_links_label_chk CHECK (char_length(label) <= 200 AND label !~ '[[:cntrl:]]'),
  CONSTRAINT project_links_url_chk
    CHECK (char_length(url) BETWEEN 8 AND 2000 AND url ~* '^https?://' AND url !~ '[[:space:][:cntrl:]]')
);
CREATE INDEX IF NOT EXISTS project_links_project_idx ON public.project_links (project_id, sort_order);

-- Row security, grants, the stamps, the company from the project, history and live events, for all three.
ALTER TABLE public.project_deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_deals FORCE ROW LEVEL SECURITY;
ALTER TABLE public.project_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_payments FORCE ROW LEVEL SECURITY;
ALTER TABLE public.project_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.project_deals, public.project_payments, public.project_links FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.project_deals, public.project_payments, public.project_links TO authenticated;
GRANT INSERT (id, project_id, bid_budget, actual_budget, award_chance) ON public.project_deals TO authenticated;
GRANT UPDATE (bid_budget, actual_budget, award_chance) ON public.project_deals TO authenticated;
GRANT INSERT (id, project_id, label, amount, due, invoiced_on, paid_on, sort_order) ON public.project_payments TO authenticated;
GRANT UPDATE (label, amount, due, invoiced_on, paid_on, sort_order) ON public.project_payments TO authenticated;
GRANT INSERT (id, project_id, label, url, sort_order) ON public.project_links TO authenticated;
GRANT UPDATE (label, url, sort_order) ON public.project_links TO authenticated;
GRANT ALL ON public.project_deals, public.project_payments, public.project_links TO service_role;

-- A personal space has no deal and no payments (its projects never carry a stage: 0141's CHECK).
CREATE OR REPLACE FUNCTION public.fn_sales_child_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.projects p WHERE p.id = NEW.project_id AND p.personal_owner_id IS NOT NULL) THEN
    RAISE EXCEPTION 'A personal space has no deal and no payments.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_sales_child_guard() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.fn_sales_child_guard() IS
  '0143: BEFORE INSERT on project_deals and project_payments: a personal space has neither. DEFINER.';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_deals', 'project_payments', 'project_links'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_populate_workspace ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_populate_workspace BEFORE INSERT ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_populate_workspace_from_project()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_audit ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_audit BEFORE INSERT OR UPDATE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_audit_touch()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_edit_history ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_edit_history AFTER INSERT OR UPDATE OR DELETE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_edit_history_capture()', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_broadcast ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_broadcast AFTER INSERT OR UPDATE OR DELETE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_sales_thin_broadcast()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['project_deals', 'project_payments'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_personal_guard ON public.%I', t, t);
    EXECUTE format('CREATE TRIGGER trg_%I_personal_guard BEFORE INSERT ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_sales_child_guard()', t, t);
  END LOOP;
END $$;

-- The policies: the deal and the payments, one gate for all four commands; the links, read by whoever can open the
-- project and written by its money audience. Every clause carries the project hop.
DO $$
DECLARE
  t   text;
  cmd text;
  v_gate text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_deals', 'project_payments', 'project_links'] LOOP
    v_gate := format('workspace_id = public.current_workspace_id() '
                     'AND (SELECT public.has_active_membership(public.current_workspace_id())) '
                     'AND public.can_access_project_deal(project_id) '
                     'AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = %I.project_id)', t);
    FOREACH cmd IN ARRAY ARRAY['select', 'insert', 'update', 'delete'] LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_' || cmd, t);
    END LOOP;
    IF t = 'project_links' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ('
                     'workspace_id = public.current_workspace_id() '
                     'AND (SELECT public.has_active_membership(public.current_workspace_id())) '
                     'AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = %I.project_id))', t || '_select', t, t);
    ELSE
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (%s)', t || '_select', t, v_gate);
    END IF;
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (%s)', t || '_insert', t, v_gate);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)',
                   t || '_update', t, v_gate, v_gate);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (%s)', t || '_delete', t, v_gate);
  END LOOP;
END $$;

COMMENT ON TABLE public.project_deals IS
  '0143: one row per project: bid_budget (what the client pays), actual_budget (what it really cost), award_chance '
  '(changes no figure). Money: read and written only by the project''s money audience (can_access_project_deal). '
  'Currency is the project''s budget_currency. Made when a project gets a stage (§4) or by an upsert on project_id.';
COMMENT ON TABLE public.project_payments IS
  '0143: a project''s payment schedule. Money: the project''s money audience only. A removed payment is an ordinary '
  'DELETE (history keeps it 90 days; Undo puts it back).';
COMMENT ON TABLE public.project_links IS
  '0143: a project''s links (http or https): read by everyone who can open the project, written by its money audience.';

-- §4 A stage brings its deal row ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_projects_stage_deal_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.sales_stage IS NOT NULL AND NEW.personal_owner_id IS NULL
     AND (TG_OP = 'INSERT' OR OLD.sales_stage IS NULL) THEN
    INSERT INTO public.project_deals (project_id, workspace_id) VALUES (NEW.id, NEW.workspace_id)
    ON CONFLICT (project_id) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.fn_projects_stage_deal_row() FROM PUBLIC, anon, authenticated;
-- CREATE OR REPLACE TRIGGER takes no ACCESS EXCLUSIVE lock on projects: readers are never held.
CREATE OR REPLACE TRIGGER trg_projects_stage_deal_row AFTER INSERT OR UPDATE OF sales_stage ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.fn_projects_stage_deal_row();
COMMENT ON FUNCTION public.fn_projects_stage_deal_row() IS
  '0143: AFTER INSERT OR UPDATE OF sales_stage on projects: a project given a stage gets its (empty) project_deals row '
  'if it has none, so the Pipeline is the deal rows a person can read. DEFINER: the caller already passed the guard.';

INSERT INTO public.project_deals (project_id, workspace_id)
SELECT p.id, p.workspace_id FROM public.projects p
 WHERE p.sales_stage IS NOT NULL AND p.personal_owner_id IS NULL
ON CONFLICT (project_id) DO NOTHING;

-- §5 The copy of the old Budget amount ---------------------------------------------------------
-- A function, so that the suite runs the very statement this file runs. A project's deal gets its Budget amount as
-- the bid budget unless a bid budget is already typed there (that one is kept; the old amount stays on the project
-- row until step I, which reports such rows). Returns how many deals it filled. The server only.
CREATE OR REPLACE FUNCTION public.copy_budget_totals_to_deals()
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_n integer;
BEGIN
  INSERT INTO public.project_deals (project_id, workspace_id, bid_budget)
  SELECT p.id, p.workspace_id, p.budget_total FROM public.projects p
   WHERE p.budget_total IS NOT NULL AND p.personal_owner_id IS NULL
  ON CONFLICT (project_id) DO UPDATE SET bid_budget = EXCLUDED.bid_budget
   WHERE public.project_deals.bid_budget IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.copy_budget_totals_to_deals() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.copy_budget_totals_to_deals() TO service_role;
COMMENT ON FUNCTION public.copy_budget_totals_to_deals() IS
  '0143: the copy of amendments B.6: each non-personal project with a budget_total gets it as its deal''s bid_budget, '
  'unless that deal already has one (kept). An INSERT into project_deals; no project row changes. Safe to run again. '
  'Returns the number of deals filled. The server only.';

DO $$
DECLARE
  v_n integer;
BEGIN
  v_n := public.copy_budget_totals_to_deals();
  RAISE NOTICE '0143: % deal(s) were given their project''s Budget amount as the bid budget', v_n;
END $$;

-- §6 Post-conditions -------------------------------------------------------------------------
DO $$
DECLARE
  t   text;
  v_n int;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_deals', 'project_payments', 'project_links'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION '0143 post-condition failed: row security is not forced on %', t;
    END IF;
    IF (SELECT string_agg(policyname, ',' ORDER BY policyname) FROM pg_policies WHERE schemaname = 'public' AND tablename = t)
       IS DISTINCT FROM t || '_delete,' || t || '_insert,' || t || '_select,' || t || '_update' THEN
      RAISE EXCEPTION '0143 post-condition failed: % does not carry exactly its four policies', t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t
                AND (permissive <> 'PERMISSIVE'
                     OR position('projects p' IN COALESCE(qual, '') || COALESCE(with_check, '')) = 0
                     OR (cmd = 'UPDATE' AND qual IS DISTINCT FROM with_check))) THEN
      RAISE EXCEPTION '0143 post-condition failed: a policy on % is restrictive, lacks the project hop, or differs between USING and WITH CHECK', t;
    END IF;
    IF has_table_privilege('anon', 'public.' || t, 'SELECT')
       OR has_column_privilege('authenticated', 'public.' || t, 'workspace_id', 'INSERT')
       OR has_column_privilege('authenticated', 'public.' || t, 'project_id', 'UPDATE')
       OR has_column_privilege('authenticated', 'public.' || t, 'created_by', 'INSERT') THEN
      RAISE EXCEPTION '0143 post-condition failed: the grants on %', t;
    END IF;
  END LOOP;
  -- The money tables' every policy asks the money rule; the links' writes do, their read does not.
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('project_deals', 'project_payments')
              AND position('can_access_project_deal(project_id)' IN COALESCE(qual, '') || COALESCE(with_check, '')) = 0)
     OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'project_links' AND cmd <> 'SELECT'
                 AND position('can_access_project_deal(project_id)' IN COALESCE(qual, '') || COALESCE(with_check, '')) = 0) THEN
    RAISE EXCEPTION '0143 post-condition failed: a money policy lacks can_access_project_deal';
  END IF;
  SELECT count(*) INTO v_n FROM pg_trigger WHERE NOT tgisinternal AND tgfoid = 'public.fn_edit_history_capture()'::regprocedure;
  IF v_n <> 25 THEN
    RAISE EXCEPTION '0143 post-condition failed: fn_edit_history_capture is on % tables, not 25', v_n;
  END IF;
  -- The copy kept every value.
  IF EXISTS (SELECT 1 FROM public.projects p LEFT JOIN public.project_deals d ON d.project_id = p.id
              WHERE p.budget_total IS NOT NULL AND p.personal_owner_id IS NULL
                AND d.bid_budget IS DISTINCT FROM p.budget_total
                AND d.created_at = now()) THEN
    RAISE EXCEPTION '0143 post-condition failed: a deal made now does not hold its project''s Budget amount';
  END IF;
  IF EXISTS (SELECT 1 FROM public.projects p WHERE p.budget_total IS NOT NULL AND p.personal_owner_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM public.project_deals d WHERE d.project_id = p.id AND d.bid_budget IS NOT NULL)) THEN
    RAISE EXCEPTION '0143 post-condition failed: a project with a Budget amount has no bid budget';
  END IF;
  IF has_function_privilege('authenticated', 'public.fn_projects_stage_deal_row()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_sales_child_guard()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.copy_budget_totals_to_deals()', 'EXECUTE') THEN
    RAISE EXCEPTION '0143 post-condition failed: a client role may run a trigger function';
  END IF;
END $$;
