-- =============================================================================
-- 0172_assistant_tick_later.sql: the tick's reach for its two scheduled model
-- calls (AI memory notes and next steps), server role only.
--
--   assistant_tick_memory_candidates(company, subject, older_than, limit)
--   assistant_tick_memory_material(company, subject, id, money, notes, clients)
--   assistant_tick_save_memory(company, subject, id, base_revision, body)
--   assistant_tick_next_steps_candidates(company, older_than, limit)
--   assistant_tick_next_steps_material(company, project, money, notes)
--   assistant_tick_save_next_steps(company, project, items)
--   assistant_tick_mark_tried(company, job, id)
--
-- Every function names ONE company and checks the thing it is asked about
-- belongs to it. The material is only the kinds the caller's switches allow:
-- money (a deal's bid and actual budgets, award chance, payments), notes (the
-- shared page and the AI memory), client records (a client's own record and a
-- project's client). No function here names the personal notes table, nor
-- reads a private project or a personal space. Each attempt is marked in
-- workspace_assistant_state.memory_runs before its call, so a subject the
-- model did not answer is not asked again until its next turn comes round. The memory is written only as that project's or client's memory page,
-- through note_save from the revision read. Next steps are at most 20 items
-- of at most 500 characters, checked again here. Writes carry the timer's
-- history mark. Nothing is deleted.
--
-- Needs 0141, 0143, 0144 (notes) and 0146 (next steps). Functions only, no
-- table altered or locked. Re-runnable.
-- =============================================================================

-- ── Which subjects are due ───────────────────────────────────────────────────
-- A project: live, not private, not a personal space, in Discovery, Bidding
-- or Active, its memory older than older_than (or never written) AND changed
-- by a person or the assistant since. A client: live, its memory older than
-- older_than (or never written).

CREATE OR REPLACE FUNCTION public.assistant_tick_memory_candidates(p_workspace uuid, p_subject text, p_older_than timestamptz, p_limit integer)
RETURNS TABLE (id uuid, title text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 0), 0), 20);
BEGIN
  IF p_workspace IS NULL OR p_older_than IS NULL OR v_limit = 0 THEN
    RETURN;
  END IF;
  IF p_subject = 'project' THEN
    RETURN QUERY
      SELECT p.id, p.title
        FROM public.projects p
        LEFT JOIN public.project_notes n ON n.project_id = p.id AND n.kind = 'memory'
       WHERE p.workspace_id = p_workspace
         AND p.deleted_at IS NULL
         AND NOT COALESCE(p.is_private, false)
         AND p.personal_owner_id IS NULL
         AND p.sales_stage IN ('discovery', 'bidding', 'active')
         AND (n.updated_at IS NULL OR n.updated_at < p_older_than)
         AND public.assistant_tick_tried_at(p_workspace, 'memory_project', p.id) < p_older_than
         AND EXISTS (SELECT 1 FROM public.edit_history h
                      WHERE h.project_id = p.id
                        AND (h.via IS NULL OR h.via IN ('app', 'assistant', 'assistant_slack'))
                        AND (n.updated_at IS NULL OR h.created_at > n.updated_at))
       ORDER BY public.assistant_tick_tried_at(p_workspace, 'memory_project', p.id), n.updated_at NULLS FIRST, p.id
       LIMIT v_limit;
  ELSIF p_subject = 'client' THEN
    RETURN QUERY
      SELECT c.id, c.name
        FROM public.clients c
        LEFT JOIN public.client_notes n ON n.client_id = c.id AND n.kind = 'memory'
       WHERE c.workspace_id = p_workspace
         AND c.deleted_at IS NULL
         AND (n.updated_at IS NULL OR n.updated_at < p_older_than)
         AND public.assistant_tick_tried_at(p_workspace, 'memory_client', c.id) < p_older_than
       ORDER BY public.assistant_tick_tried_at(p_workspace, 'memory_client', c.id), n.updated_at NULLS FIRST, c.id
       LIMIT v_limit;
  END IF;
END;
$$;

-- ── A project's facts, and what the switches add ─────────────────────────────

CREATE OR REPLACE FUNCTION public.assistant_tick_project_material(p_workspace uuid, p_project uuid, p_money boolean, p_notes boolean, p_clients boolean)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  p     record;
  v_out jsonb := '[]'::jsonb;
  v_txt text;
BEGIN
  SELECT pr.* INTO p FROM public.projects pr
   WHERE pr.id = p_project AND pr.workspace_id = p_workspace AND pr.deleted_at IS NULL
     AND NOT COALESCE(pr.is_private, false) AND pr.personal_owner_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not this company''s project' USING ERRCODE = '22023';
  END IF;
  v_out := v_out || jsonb_build_array(jsonb_build_object('title', 'Facts', 'text', concat_ws(E'\n',
    'Title: ' || p.title, 'Stage: ' || COALESCE(p.sales_stage, 'none'), 'Status: ' || COALESCE(p.status::text, 'none'),
    'Type: ' || COALESCE(p.project_type, 'none'),
    'Dates: ' || COALESCE(p.start_date::text, '?') || ' to ' || COALESCE(p.end_date::text, '?'),
    'Tasks: ' || (SELECT concat_ws(', ', VARIADIC array_agg(t.status || ' ' || t.n ORDER BY t.status))
                    FROM (SELECT COALESCE(status::text, 'none') AS status, count(*) AS n FROM public.tasks
                           WHERE project_id = p.id AND deleted_at IS NULL GROUP BY 1) t))));
  IF p_clients THEN
    SELECT concat_ws(E'\n', 'Client: ' || c.name, 'Industry: ' || c.industry, 'Contact: ' || c.poc_name)
      INTO v_txt FROM public.clients c WHERE c.id = p.client_id AND c.workspace_id = p_workspace AND c.deleted_at IS NULL;
    IF v_txt IS NOT NULL THEN
      v_out := v_out || jsonb_build_array(jsonb_build_object('title', 'Client', 'text', v_txt));
    END IF;
  END IF;
  IF p_money THEN
    SELECT concat_ws(E'\n', 'Currency: ' || COALESCE(p.budget_currency, 'USD'), 'Bid budget: ' || d.bid_budget,
                     'Actual budget: ' || d.actual_budget, 'Award chance: ' || d.award_chance || '%')
      INTO v_txt FROM public.project_deals d WHERE d.project_id = p.id AND d.workspace_id = p_workspace;
    IF v_txt IS NOT NULL THEN
      v_out := v_out || jsonb_build_array(jsonb_build_object('title', 'Deal', 'text', v_txt));
    END IF;
    SELECT string_agg(concat_ws(' | ', y.label, y.amount::text, 'due ' || y.due, 'invoiced ' || y.invoiced_on, 'paid ' || y.paid_on), E'\n' ORDER BY y.sort_order, y.id)
      INTO v_txt FROM public.project_payments y WHERE y.project_id = p.id AND y.workspace_id = p_workspace;
    IF v_txt IS NOT NULL THEN
      v_out := v_out || jsonb_build_array(jsonb_build_object('title', 'Payments', 'text', v_txt));
    END IF;
  END IF;
  IF p_notes THEN
    SELECT left(n.body, 20000) INTO v_txt FROM public.project_notes n WHERE n.project_id = p.id AND n.kind = 'shared';
    IF v_txt IS NOT NULL AND v_txt <> '' THEN
      v_out := v_out || jsonb_build_array(jsonb_build_object('title', 'Shared notes', 'text', v_txt));
    END IF;
  END IF;
  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.assistant_tick_memory_material(p_workspace uuid, p_subject text, p_id uuid, p_money boolean, p_notes boolean, p_clients boolean)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_material jsonb := '[]'::jsonb;
  v_body     text := '';
  v_rev      bigint := 0;
  c          record;
  v_txt      text;
BEGIN
  IF NOT COALESCE(p_notes, false) THEN
    RAISE EXCEPTION 'the memory page is a note: the notes switch is off' USING ERRCODE = '22023';
  END IF;
  IF p_subject = 'project' THEN
    v_material := public.assistant_tick_project_material(p_workspace, p_id, COALESCE(p_money, false), true, COALESCE(p_clients, false));
    SELECT n.body, n.revision INTO v_body, v_rev FROM public.project_notes n WHERE n.project_id = p_id AND n.kind = 'memory';
  ELSIF p_subject = 'client' THEN
    IF NOT COALESCE(p_clients, false) THEN
      RAISE EXCEPTION 'a client''s memory is made from its record: the client-records switch is off' USING ERRCODE = '22023';
    END IF;
    SELECT cl.* INTO c FROM public.clients cl WHERE cl.id = p_id AND cl.workspace_id = p_workspace AND cl.deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not this company''s client' USING ERRCODE = '22023';
    END IF;
    v_material := jsonb_build_array(jsonb_build_object('title', 'Client', 'text', concat_ws(E'\n',
      'Name: ' || c.name, 'Industry: ' || c.industry, 'Website: ' || c.website, 'Contact: ' || c.poc_name,
      'Location: ' || c.hq_location)));
    SELECT string_agg(concat_ws(' | ', p.title, 'stage ' || COALESCE(p.sales_stage, 'none'), 'status ' || COALESCE(p.status::text, 'none'),
                                CASE WHEN p_money THEN 'bid ' || d.bid_budget || ' ' || COALESCE(p.budget_currency, 'USD') END), E'\n' ORDER BY p.title)
      INTO v_txt
      FROM public.projects p LEFT JOIN public.project_deals d ON d.project_id = p.id
     WHERE p.workspace_id = p_workspace AND p.client_id = p_id AND p.deleted_at IS NULL
       AND NOT COALESCE(p.is_private, false) AND p.personal_owner_id IS NULL;
    IF v_txt IS NOT NULL THEN
      v_material := v_material || jsonb_build_array(jsonb_build_object('title', 'Projects', 'text', v_txt));
    END IF;
    SELECT left(n.body, 20000) INTO v_txt FROM public.client_notes n WHERE n.client_id = p_id AND n.kind = 'shared';
    IF v_txt IS NOT NULL AND v_txt <> '' THEN
      v_material := v_material || jsonb_build_array(jsonb_build_object('title', 'Shared notes', 'text', v_txt));
    END IF;
    SELECT n.body, n.revision INTO v_body, v_rev FROM public.client_notes n WHERE n.client_id = p_id AND n.kind = 'memory';
  ELSE
    RAISE EXCEPTION 'subject is project or client' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('material', v_material, 'page', jsonb_build_object('body', COALESCE(v_body, ''), 'revision', COALESCE(v_rev, 0)));
END;
$$;

-- ── Writing the memory: that page only, from the revision read ────────────────

CREATE OR REPLACE FUNCTION public.assistant_tick_save_memory(p_workspace uuid, p_subject text, p_id uuid, p_base_revision bigint, p_body text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  r record;
BEGIN
  IF p_subject = 'project' THEN
    PERFORM 1 FROM public.projects p WHERE p.id = p_id AND p.workspace_id = p_workspace AND p.deleted_at IS NULL
       AND NOT COALESCE(p.is_private, false) AND p.personal_owner_id IS NULL;
  ELSIF p_subject = 'client' THEN
    PERFORM 1 FROM public.clients c WHERE c.id = p_id AND c.workspace_id = p_workspace AND c.deleted_at IS NULL;
  ELSE
    RAISE EXCEPTION 'subject is project or client' USING ERRCODE = '22023';
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not this company''s %', p_subject USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('wilson.surface', 'scheduled', true);
  SELECT * INTO r FROM public.note_save(p_subject, p_id, 'memory', p_base_revision, p_body);
  RETURN jsonb_build_object('saved', r.saved, 'body', r.body, 'revision', r.revision);
END;
$$;

-- ── Next steps ───────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.assistant_tick_next_steps_candidates(p_workspace uuid, p_older_than timestamptz, p_limit integer)
RETURNS TABLE (id uuid, title text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 0), 0), 20);
BEGIN
  IF p_workspace IS NULL OR p_older_than IS NULL OR v_limit = 0 THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT p.id, p.title
      FROM public.projects p
      LEFT JOIN public.project_next_steps s ON s.project_id = p.id
     WHERE p.workspace_id = p_workspace
       AND p.deleted_at IS NULL
       AND NOT COALESCE(p.is_private, false)
       AND p.personal_owner_id IS NULL
       AND p.sales_stage IN ('discovery', 'bidding', 'active')
       AND (s.written_at IS NULL OR s.written_at < p_older_than)
       AND public.assistant_tick_tried_at(p_workspace, 'next_steps', p.id) < p_older_than
       AND EXISTS (SELECT 1 FROM public.edit_history h
                    WHERE h.project_id = p.id
                      AND (h.via IS NULL OR h.via IN ('app', 'assistant', 'assistant_slack'))
                      AND (s.written_at IS NULL OR h.created_at > s.written_at))
     ORDER BY public.assistant_tick_tried_at(p_workspace, 'next_steps', p.id), s.written_at NULLS FIRST, p.id
     LIMIT v_limit;
END;
$$;

CREATE OR REPLACE FUNCTION public.assistant_tick_next_steps_material(p_workspace uuid, p_project uuid, p_money boolean, p_notes boolean)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_out jsonb;
  v_txt text;
BEGIN
  -- The AI memory is not sent here: it may hold what an earlier, wider set of switches let in.
  v_out := public.assistant_tick_project_material(p_workspace, p_project, COALESCE(p_money, false), COALESCE(p_notes, false), false);
  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.assistant_tick_save_next_steps(p_workspace uuid, p_project uuid, p_items jsonb)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_item jsonb;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 20 THEN
    RAISE EXCEPTION 'next steps: at most 20 items' USING ERRCODE = '22023';
  END IF;
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(v_item)) <> 1
       OR jsonb_typeof(v_item -> 'text') IS DISTINCT FROM 'string'
       OR char_length(btrim(v_item ->> 'text')) NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'next steps: each item is { text } of 1 to 500 characters' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  PERFORM 1 FROM public.projects p WHERE p.id = p_project AND p.workspace_id = p_workspace AND p.deleted_at IS NULL
     AND NOT COALESCE(p.is_private, false) AND p.personal_owner_id IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not this company''s project' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('wilson.surface', 'scheduled', true);
  INSERT INTO public.project_next_steps AS s (project_id, workspace_id, items, written_at)
  VALUES (p_project, p_workspace, p_items, now())
  ON CONFLICT (project_id) DO UPDATE SET items = EXCLUDED.items, written_at = EXCLUDED.written_at
   WHERE s.workspace_id = p_workspace;
  RETURN FOUND;
END;
$$;

-- ── Attempt marks: one per job and subject, in the company's state row ──────────

CREATE OR REPLACE FUNCTION public.assistant_tick_tried_at(p_workspace uuid, p_job text, p_id uuid)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_at timestamptz;
BEGIN
  SELECT (s.memory_runs ->> (p_job || ':' || p_id::text))::timestamptz INTO v_at
    FROM public.workspace_assistant_state s WHERE s.workspace_id = p_workspace;
  RETURN COALESCE(v_at, '-infinity'::timestamptz);
EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow THEN
  RETURN '-infinity'::timestamptz;
END;
$$;

CREATE OR REPLACE FUNCTION public.assistant_tick_mark_tried(p_workspace uuid, p_job text, p_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_workspace IS NULL OR p_id IS NULL OR p_job NOT IN ('memory_project', 'memory_client', 'next_steps') THEN
    RAISE EXCEPTION 'mark_tried: a company, a job and an id' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('wilson.surface', 'scheduled', true);
  INSERT INTO public.workspace_assistant_state AS s (workspace_id, memory_runs)
  VALUES (p_workspace, jsonb_build_object(p_job || ':' || p_id::text, now()))
  ON CONFLICT (workspace_id) DO UPDATE
     SET memory_runs = COALESCE(s.memory_runs, '{}'::jsonb) || jsonb_build_object(p_job || ':' || p_id::text, now());
END;
$$;

-- ── Who may run them: the server role, and nobody else ──────────────────────

DO $grants$
DECLARE
  v_fn text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.assistant_tick_memory_candidates(uuid, text, timestamptz, integer)',
    'public.assistant_tick_project_material(uuid, uuid, boolean, boolean, boolean)',
    'public.assistant_tick_memory_material(uuid, text, uuid, boolean, boolean, boolean)',
    'public.assistant_tick_save_memory(uuid, text, uuid, bigint, text)',
    'public.assistant_tick_next_steps_candidates(uuid, timestamptz, integer)',
    'public.assistant_tick_next_steps_material(uuid, uuid, boolean, boolean)',
    'public.assistant_tick_save_next_steps(uuid, uuid, jsonb)',
    'public.assistant_tick_tried_at(uuid, text, uuid)',
    'public.assistant_tick_mark_tried(uuid, text, uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn);
  END LOOP;
END
$grants$;

DO $post$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_bad
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname LIKE 'assistant\_tick\_%'
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')
          OR NOT p.prosecdef);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0172: these tick functions are open to a client role or are not definers: %', v_bad;
  END IF;
END
$post$;
