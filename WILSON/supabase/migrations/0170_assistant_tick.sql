-- =============================================================================
-- 0170_assistant_tick.sql: the assistant's hourly tick, and the ticket that
-- lets it in.
--
-- Once an hour the database's own timer (pg_cron) runs
-- public.assistant_tick_fire(). That function:
--   1. reads the address of the Edge Function assistant-tick from a one-row
--      table only the server role may read. NO ROW, NO TICK: it returns
--      'no_address' and does nothing else;
--   2. writes a single-use ticket (a random id and the time);
--   3. posts the ticket's id, and nothing else, to that address (pg_net).
--
-- assistant-tick then asks public.assistant_tick_claim(id) with the server
-- key. The claim succeeds once, for a ticket under two minutes old that
-- nobody claimed: an invented id, a replayed id, an old id and a second claim
-- all answer false. So there is no standing secret to type, rotate or leak.
--
-- The job is scheduled only where both pg_cron and pg_net are installed, and
-- says so otherwise (CI's fresh database may have neither; it still applies
-- this file). This file installs neither.
--
-- Additive only: two new tables, two new functions, one cron job. No existing
-- table is altered or locked. Re-runnable.
-- =============================================================================

-- ── 1. Where the tick goes (one row, or none) ────────────────────────────────

CREATE TABLE IF NOT EXISTS public.assistant_tick_address (
  singleton  BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
  url        TEXT NOT NULL CHECK (url ~ '^https://[a-z0-9.-]{1,200}(:[0-9]{1,5})?/functions/v1/assistant-tick$'),
  set_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.assistant_tick_address IS
  '0170: the address of the Edge Function assistant-tick on this environment. One row or none: no row, no tick. Read by the server role only; set by the owner by hand.';

ALTER TABLE public.assistant_tick_address ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistant_tick_address FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.assistant_tick_address FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.assistant_tick_address TO service_role;

-- ── 2. The tickets ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.assistant_tick_tickets (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at  TIMESTAMPTZ
);

COMMENT ON TABLE public.assistant_tick_tickets IS
  '0170: one single-use ticket per tick. Written by assistant_tick_fire, claimed once by assistant_tick_claim within two minutes. No client role reads or writes it.';

CREATE INDEX IF NOT EXISTS assistant_tick_tickets_created_idx
  ON public.assistant_tick_tickets (created_at DESC);

ALTER TABLE public.assistant_tick_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistant_tick_tickets FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.assistant_tick_tickets FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.assistant_tick_tickets TO service_role;

-- ── 3. The knock: write a ticket and post its id ─────────────────────────────

CREATE OR REPLACE FUNCTION public.assistant_tick_fire()
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_url TEXT;
  v_id  UUID;
BEGIN
  SELECT a.url INTO v_url FROM public.assistant_tick_address a WHERE a.singleton;
  IF v_url IS NULL THEN
    RETURN 'no_address';
  END IF;
  IF to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') IS NULL THEN
    RETURN 'no_net';
  END IF;
  INSERT INTO public.assistant_tick_tickets DEFAULT VALUES RETURNING id INTO v_id;
  -- Dynamic only so that this file loads where pg_net is absent; every value is a parameter.
  EXECUTE 'SELECT net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 5000)'
    USING v_url, jsonb_build_object('ticket', v_id), jsonb_build_object('content-type', 'application/json');
  RETURN 'fired';
END;
$$;

COMMENT ON FUNCTION public.assistant_tick_fire() IS
  '0170: the hourly knock. No address row: does nothing. Otherwise writes one ticket and posts its id to assistant-tick. Run by the cron job only.';

REVOKE ALL ON FUNCTION public.assistant_tick_fire() FROM PUBLIC, anon, authenticated, service_role;

-- ── 4. The claim: once, within two minutes ───────────────────────────────────

CREATE OR REPLACE FUNCTION public.assistant_tick_claim(p_ticket UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_ticket IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.assistant_tick_tickets t
     SET claimed_at = now()
   WHERE t.id = p_ticket
     AND t.claimed_at IS NULL
     AND t.created_at > now() - interval '2 minutes'
     AND t.created_at <= now() + interval '5 seconds';
  RETURN FOUND;
END;
$$;

COMMENT ON FUNCTION public.assistant_tick_claim(UUID) IS
  '0170: true exactly once for a ticket under two minutes old that nobody claimed; false for an invented, replayed, old or already claimed id. Server role only.';

REVOKE ALL ON FUNCTION public.assistant_tick_claim(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assistant_tick_claim(UUID) TO service_role;

-- ── 5. The schedule ──────────────────────────────────────────────────────────
-- Scheduled only where BOTH extensions are already installed: this file never
-- installs one (pg_net starts a worker of its own; installing it is the
-- environment owner's step). Where either is missing it says so, and running
-- this block again after installing them schedules the job. cron.schedule()
-- upserts by job name, so a re-run is idempotent.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    PERFORM cron.schedule(
      'wilson-assistant-tick',
      '0 * * * *',
      $job$ SELECT public.assistant_tick_fire(); $job$
    );
  ELSE
    RAISE NOTICE 'pg_cron or pg_net is not installed: the assistant tick is not scheduled';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'could not schedule the assistant tick: %', SQLERRM;
END $$;

-- ── 6. Post-conditions ───────────────────────────────────────────────────────

DO $post$
DECLARE
  v_t TEXT;
BEGIN
  FOREACH v_t IN ARRAY ARRAY['public.assistant_tick_address', 'public.assistant_tick_tickets'] LOOP
    IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = v_t::regclass) THEN
      RAISE EXCEPTION '0170: % must have row security enabled and forced', v_t;
    END IF;
    IF has_table_privilege('anon', v_t, 'SELECT') OR has_table_privilege('authenticated', v_t, 'SELECT')
       OR has_table_privilege('authenticated', v_t, 'INSERT') OR has_table_privilege('authenticated', v_t, 'UPDATE')
       OR has_table_privilege('service_role', v_t, 'INSERT') OR has_table_privilege('service_role', v_t, 'UPDATE')
       OR has_table_privilege('service_role', v_t, 'DELETE') THEN
      RAISE EXCEPTION '0170: % is readable by the server role only, and written by no client role', v_t;
    END IF;
  END LOOP;
  IF has_function_privilege('service_role', 'public.assistant_tick_fire()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.assistant_tick_fire()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.assistant_tick_fire()', 'EXECUTE') THEN
    RAISE EXCEPTION '0170: assistant_tick_fire is run by the cron job only';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.assistant_tick_claim(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.assistant_tick_claim(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.assistant_tick_claim(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION '0170: assistant_tick_claim is the server role''s only';
  END IF;
END
$post$;
