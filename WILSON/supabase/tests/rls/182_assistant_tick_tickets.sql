-- =============================================================================
-- 182_assistant_tick_tickets.sql: the assistant's hourly tick (0170).
--
-- A. Structure: the address table and the tickets are closed to every client
--    role (row security on and forced; the server role reads, nobody writes);
--    the knock is run by nobody but its owner (the cron job); the claim is the
--    server role's alone.
-- B. No address row, no tick: the knock does nothing and writes no ticket.
-- C. With an address the knock writes exactly one ticket (or, where pg_net is
--    absent, none, and says so).
-- D. The claim: a fresh ticket once; claimed twice, replayed, invented, expired,
--    dated ahead and null all refused.
-- E. Failing controls: each clause of the claim, removed in this rolled-back
--    transaction, lets its refused case through.
-- =============================================================================

BEGIN;
SELECT plan(29);

-- ── A. Structure ─────────────────────────────────────────────────────────────

SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.assistant_tick_address'::regclass),
  'A1 assistant_tick_address: row security on and forced');
SELECT ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.assistant_tick_tickets'::regclass),
  'A2 assistant_tick_tickets: row security on and forced');
SELECT ok(NOT has_table_privilege('authenticated', 'public.assistant_tick_address', 'SELECT')
          AND NOT has_table_privilege('anon', 'public.assistant_tick_address', 'SELECT')
          AND has_table_privilege('service_role', 'public.assistant_tick_address', 'SELECT'),
  'A3 only the server role reads the address');
SELECT ok(NOT has_table_privilege('service_role', 'public.assistant_tick_address', 'INSERT')
          AND NOT has_table_privilege('service_role', 'public.assistant_tick_address', 'UPDATE')
          AND NOT has_table_privilege('authenticated', 'public.assistant_tick_address', 'INSERT'),
  'A4 no client role writes the address');
SELECT ok(NOT has_table_privilege('authenticated', 'public.assistant_tick_tickets', 'SELECT')
          AND NOT has_table_privilege('anon', 'public.assistant_tick_tickets', 'SELECT')
          AND NOT has_table_privilege('service_role', 'public.assistant_tick_tickets', 'INSERT')
          AND NOT has_table_privilege('service_role', 'public.assistant_tick_tickets', 'UPDATE')
          AND NOT has_table_privilege('service_role', 'public.assistant_tick_tickets', 'DELETE'),
  'A5 tickets: no client role writes them; only the server role reads');
SELECT ok(NOT has_function_privilege('service_role', 'public.assistant_tick_fire()', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.assistant_tick_fire()', 'EXECUTE')
          AND NOT has_function_privilege('anon', 'public.assistant_tick_fire()', 'EXECUTE'),
  'A6 the knock is run by no client role');
SELECT ok(has_function_privilege('service_role', 'public.assistant_tick_claim(uuid)', 'EXECUTE')
          AND NOT has_function_privilege('authenticated', 'public.assistant_tick_claim(uuid)', 'EXECUTE')
          AND NOT has_function_privilege('anon', 'public.assistant_tick_claim(uuid)', 'EXECUTE'),
  'A7 the claim is the server role''s alone');
SELECT ok((SELECT bool_and(p.prosecdef AND p.proconfig::text LIKE '%search_path=public, pg_temp%')
             FROM pg_proc p WHERE p.oid IN ('public.assistant_tick_fire()'::regprocedure, 'public.assistant_tick_claim(uuid)'::regprocedure)),
  'A8 both functions are definers with a pinned search path');
SELECT ok((SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.proname IN ('assistant_tick_fire', 'assistant_tick_claim')) = 2,
  'A9 one signature each: no overload takes input from the caller');

SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.assistant_tick_claim(gen_random_uuid()) $$, '42501'::char(5), NULL,
  'A10 a signed-in person cannot claim a ticket');
SELECT throws_ok($$ SELECT * FROM public.assistant_tick_address $$, '42501'::char(5), NULL,
  'A11 a signed-in person cannot read the address');
RESET ROLE;

-- ── B. No row, no tick ───────────────────────────────────────────────────────

DELETE FROM public.assistant_tick_address;
DELETE FROM public.assistant_tick_tickets;
SELECT is(public.assistant_tick_fire(), 'no_address', 'B1 no address row: the knock answers no_address');
SELECT is((SELECT count(*) FROM public.assistant_tick_tickets), 0::bigint, 'B2 and writes no ticket');

-- ── C. With an address (never sent: this transaction is rolled back) ─────────

INSERT INTO public.assistant_tick_address (url) VALUES ('https://tick.example.invalid/functions/v1/assistant-tick');
SELECT is(public.assistant_tick_fire(),
  CASE WHEN to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') IS NULL THEN 'no_net' ELSE 'fired' END,
  'C1 with an address the knock fires (says no_net where pg_net is absent)');
SELECT is((SELECT count(*) FROM public.assistant_tick_tickets),
  CASE WHEN to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') IS NULL THEN 0::bigint ELSE 1::bigint END,
  'C1b and writes exactly one ticket (none where pg_net is absent)');
SELECT throws_ok($$ INSERT INTO public.assistant_tick_address (singleton, url) VALUES (false, 'https://x.example.invalid/functions/v1/assistant-tick') $$,
  '23514'::char(5), NULL, 'C2 the address table holds one row at most');
SELECT throws_ok($$ UPDATE public.assistant_tick_address SET url = 'http://tick.example.invalid/functions/v1/assistant-tick' $$,
  '23514'::char(5), NULL, 'C3 the address is an https address of assistant-tick, nothing else');

-- ── D. The claim ─────────────────────────────────────────────────────────────

DELETE FROM public.assistant_tick_tickets;
INSERT INTO public.assistant_tick_tickets (id, created_at) VALUES
  ('18200000-0000-0000-0000-000000000001', now() - interval '30 seconds'),
  ('18200000-0000-0000-0000-000000000002', now() - interval '3 minutes'),
  ('18200000-0000-0000-0000-000000000003', now() + interval '1 hour'),
  ('18200000-0000-0000-0000-000000000004', now() - interval '10 seconds');

SET LOCAL ROLE service_role;
SELECT is(public.assistant_tick_claim('18200000-0000-0000-0000-000000000001'), true, 'D1 a fresh ticket is claimed');
SELECT is(public.assistant_tick_claim('18200000-0000-0000-0000-000000000001'), false, 'D2 the same ticket claimed twice: refused');
SELECT is(public.assistant_tick_claim('18200000-0000-0000-0000-0000000000ff'), false, 'D3 an invented id: refused');
SELECT is(public.assistant_tick_claim('18200000-0000-0000-0000-000000000002'), false, 'D4 a ticket over two minutes old: refused');
SELECT is(public.assistant_tick_claim('18200000-0000-0000-0000-000000000003'), false, 'D5 a ticket dated ahead: refused');
SELECT is(public.assistant_tick_claim(NULL), false, 'D6 no id: refused');
RESET ROLE;
SELECT ok((SELECT claimed_at IS NOT NULL FROM public.assistant_tick_tickets WHERE id = '18200000-0000-0000-0000-000000000001')
          AND (SELECT claimed_at IS NULL FROM public.assistant_tick_tickets WHERE id = '18200000-0000-0000-0000-000000000002'),
  'D7 only the claimed ticket is marked');

-- ── E. Failing controls (planted here, rolled back) ──────────────────────────

-- E1: without "unclaimed", a replay gets in.
CREATE OR REPLACE FUNCTION public.assistant_tick_claim(p_ticket UUID) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.assistant_tick_tickets t SET claimed_at = now()
   WHERE t.id = p_ticket AND t.created_at > now() - interval '2 minutes' AND t.created_at <= now() + interval '5 seconds';
  RETURN FOUND;
END; $$;
SELECT is(public.assistant_tick_claim('18200000-0000-0000-0000-000000000001'), true,
  'E1 control: with the unclaimed clause removed, D2''s replay gets in');

-- E2: without the age clause, an old ticket gets in.
CREATE OR REPLACE FUNCTION public.assistant_tick_claim(p_ticket UUID) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.assistant_tick_tickets t SET claimed_at = now()
   WHERE t.id = p_ticket AND t.claimed_at IS NULL AND t.created_at <= now() + interval '5 seconds';
  RETURN FOUND;
END; $$;
SELECT is(public.assistant_tick_claim('18200000-0000-0000-0000-000000000002'), true,
  'E2 control: with the age clause removed, D4''s old ticket gets in');

-- E3: without the "not ahead" clause, a ticket dated ahead gets in.
CREATE OR REPLACE FUNCTION public.assistant_tick_claim(p_ticket UUID) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.assistant_tick_tickets t SET claimed_at = now()
   WHERE t.id = p_ticket AND t.claimed_at IS NULL AND t.created_at > now() - interval '2 minutes';
  RETURN FOUND;
END; $$;
SELECT is(public.assistant_tick_claim('18200000-0000-0000-0000-000000000003'), true,
  'E3 control: with the ahead clause removed, D5''s ticket gets in');

-- E4: without the address check, the knock writes a ticket with no address.
DELETE FROM public.assistant_tick_address;
DELETE FROM public.assistant_tick_tickets;
CREATE OR REPLACE FUNCTION public.assistant_tick_fire() RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.assistant_tick_tickets DEFAULT VALUES;
  RETURN 'fired';
END; $$;
SELECT is(public.assistant_tick_fire(), 'fired', 'E4 control: with the address check removed, the knock fires with no row');
SELECT is((SELECT count(*) FROM public.assistant_tick_tickets), 1::bigint, 'E5 control: and B2 would see a ticket');

SELECT * FROM finish();
ROLLBACK;
