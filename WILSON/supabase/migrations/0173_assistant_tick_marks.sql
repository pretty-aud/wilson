-- =============================================================================
-- 0173_assistant_tick_marks.sql: the tick's attempt marks stay small and
-- never stop a step (0172 restated, two functions).
--
-- workspace_assistant_state.memory_runs holds one attempt mark per job and
-- subject. 0146 bounds the column at 64 KiB, and 0172 never removed a mark,
-- so a company with some hundreds of projects would fill it and every later
-- mark would be refused. Now:
--   * assistant_tick_mark_tried keeps only the marks of the last eight days
--     (the longest turn, weekly, and a day's margin) when it adds one; every
--     guard of 0172's body is kept (the three jobs, a company and an id, the
--     timer's history mark, one company's row only);
--   * assistant_tick_tried_at reads any value that is not a time as "never
--     tried" (data_exception covers every bad date, time and zone), instead
--     of failing the candidate query that asked.
-- Functions only: no table is altered or locked. Re-runnable.
-- =============================================================================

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
EXCEPTION WHEN data_exception THEN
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
DECLARE
  v_key text;
BEGIN
  IF p_workspace IS NULL OR p_id IS NULL OR p_job NOT IN ('memory_project', 'memory_client', 'next_steps') THEN
    RAISE EXCEPTION 'mark_tried: a company, a job and an id' USING ERRCODE = '22023';
  END IF;
  v_key := p_job || ':' || p_id::text;
  PERFORM set_config('wilson.surface', 'scheduled', true);
  INSERT INTO public.workspace_assistant_state AS s (workspace_id, memory_runs)
  VALUES (p_workspace, jsonb_build_object(v_key, now()))
  ON CONFLICT (workspace_id) DO UPDATE
     SET memory_runs = COALESCE((
           SELECT jsonb_object_agg(e.key, e.value)
             FROM jsonb_each(COALESCE(s.memory_runs, '{}'::jsonb)) e
            WHERE e.key <> v_key
              AND public.assistant_tick_mark_recent(e.value)), '{}'::jsonb)
         || jsonb_build_object(v_key, now());
END;
$$;

-- A mark of the last eight days; anything that is not a time is dropped.
CREATE OR REPLACE FUNCTION public.assistant_tick_mark_recent(p_value jsonb)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN jsonb_typeof(p_value) = 'string' AND (p_value #>> '{}')::timestamptz > now() - interval '8 days';
EXCEPTION WHEN data_exception THEN
  RETURN false;
END;
$$;

DO $grants$
DECLARE
  v_fn text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.assistant_tick_tried_at(uuid, text, uuid)',
    'public.assistant_tick_mark_tried(uuid, text, uuid)',
    'public.assistant_tick_mark_recent(jsonb)'] LOOP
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
    RAISE EXCEPTION '0173: these tick functions are open to a client role or are not definers: %', v_bad;
  END IF;
END
$post$;
