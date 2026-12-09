-- =============================================================================
-- 0162_slack_connection.sql: the Slack side of the assistant (build 7 of the
-- assistant, clients and Pipeline track).
--
-- One Slack endpoint serves every company. It finds the company by Slack's
-- team id, checks the request against that company's own signing secret, and
-- acts as the person who wrote the message. This file holds what that needs:
--
--   1. workspace_slack          one row per company: which Slack workspace,
--                               the switch, the delivery stamps the Admin
--                               terminal's card reads. Server only.
--   2. workspace_slack_secrets  the bot token and the signing secret, sealed
--                               (AES-256-GCM under WILSON_SLACK_KEY_SECRET,
--                               an Edge Function secret, never in Postgres).
--                               Server only: the 0028 / 0051 shape exactly.
--   3. slack_identities         a Slack person to a WILSON account. An email
--                               match only PROPOSES (confirmed_at NULL); the
--                               person confirms once while signed in, or an
--                               admin links by hand. Only the ids are kept:
--                               no email, no name. Server only, plus two
--                               functions the person calls for their own.
--   4. slack_events_seen        Slack's event ids already taken, so a retry
--                               or a replay never runs a second turn. Kept
--                               two days (each claim clears the company's
--                               older rows). Server only.
--   5. slack_channels           the channels WILSON is in, as Slack reported
--                               them at the last sync, for the pickers.
--                               Public channels: every active member reads;
--                               private ones: live admins. Server writes.
--
-- Functions:
--   assistant_claims_for(user, workspace)   service only. The claims a Slack
--       turn runs under: WILSON's own claims hook, run for that person with
--       the linked company as the active one; NULL unless Slack is switched
--       on, the person's link is confirmed and the person is a live member
--       there; aal fixed at aal1 (Slack is not a second factor).
--   slack_match_members(workspace, people)  service only. For each Slack
--       person, the one active member of that company whose confirmed sign-in
--       email is theirs (none, several, or a synthesized address: left out).
--   slack_event_claim(workspace, event id)  service only. True the first time.
--   slack_note_delivery(workspace, ok)      service only. The card's stamps.
--   slack_connection_save / _clear          service only. The admin's save and
--       disconnect, each one transaction (never half saved).
--   slack_identity_link                     service only. An admin's hand link,
--       decided in one transaction.
--   slack_identity_mine()                   a person: their own proposals.
--   slack_identity_answer(slack user, yes)  a person: confirm or decline
--       their own proposal.
--
-- Nothing here is restated: no existing function, policy or table changes.
-- Every table is new, so the file is re-runnable (IF NOT EXISTS, OR REPLACE,
-- DROP POLICY IF EXISTS).
-- =============================================================================

-- ── 0. Pre-flight ────────────────────────────────────────────────────────────
-- The new tables lock nobody, but their foreign keys take a short SHARE ROW
-- EXCLUSIVE lock on workspaces and workspace_members until the transaction
-- ends (writes to those two wait; reads do not). Both are taken first, in one
-- statement, with NOWAIT: all at once or a refusal in milliseconds holding
-- nothing (a refusal is safe: wait ten seconds and run the file again).
DO $preflight$
BEGIN
  SET LOCAL lock_timeout = '4s';
  LOCK TABLE public.workspaces, public.workspace_members IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  IF to_regprocedure('public.custom_access_token_hook(jsonb)') IS NULL
     OR to_regprocedure('public.has_active_membership(uuid)') IS NULL
     OR to_regprocedure('public.is_live_workspace_admin(uuid)') IS NULL
     OR to_regprocedure('public.current_workspace_id()') IS NULL THEN
    RAISE EXCEPTION '0162: a helper it builds on is missing (custom_access_token_hook, has_active_membership, is_live_workspace_admin, current_workspace_id)';
  END IF;
END
$preflight$;

-- ── 1. workspace_slack ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.workspace_slack (
  workspace_id         uuid PRIMARY KEY REFERENCES public.workspaces(id) ON DELETE CASCADE,
  -- One Slack workspace, one company: the endpoint finds the company by it.
  team_id              text UNIQUE CHECK (team_id ~ '^T[A-Z0-9]{2,30}$'),
  team_name            text CHECK (char_length(team_name) BETWEEN 1 AND 200),
  bot_user_id          text CHECK (bot_user_id ~ '^[UW][A-Z0-9]{2,30}$'),
  -- The company's Slack switch: while false no Slack message is acted on and
  -- nothing is posted. Off until an admin turns it on.
  enabled              boolean NOT NULL DEFAULT false,
  leads_channel_id     text CHECK (leads_channel_id ~ '^[CG][A-Z0-9]{2,30}$'),
  -- The leads channel is OPEN (deals, money and the brief shown there) only
  -- while every person in it is a linked admin of the company; checked at
  -- each sync (stored here for the card) and again before every post.
  leads_open           boolean,
  leads_not_admins     integer CHECK (leads_not_admins >= 0),
  leads_checked_at     timestamptz,
  -- The card's status line: the last signed delivery, the last refused one,
  -- the last failed call to Slack and the last one that worked.
  last_delivery_at     timestamptz,
  last_refused_at      timestamptz,
  last_error_code      text CHECK (last_error_code ~ '^[a-z_]{1,40}$'),
  last_error_at        timestamptz,
  last_ok_at           timestamptz,
  synced_at            timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  updated_by           uuid
);

ALTER TABLE public.workspace_slack ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_slack FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.workspace_slack FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.workspace_slack TO service_role;

COMMENT ON TABLE public.workspace_slack IS
  '0162: one row per company that connected Slack: its Slack workspace (team_id UNIQUE), the switch, the leads channel and the delivery stamps of the Admin terminal''s card. Server only: RLS forced, zero policies; the card reads it through the slack-settings Edge Function.';

-- ── 2. workspace_slack_secrets ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.workspace_slack_secrets (
  workspace_id               uuid PRIMARY KEY REFERENCES public.workspaces(id) ON DELETE CASCADE,
  -- Envelopes (base64, or v<n>. and base64), never the values. 4096 is the
  -- 0028 sanity cap, not a format check.
  -- An envelope's shape: base64, or v<n>. and base64, and long enough to hold
  -- an IV, a tag and a secret of at least 20 characters. A plain bot token
  -- (xoxb-, with dashes) or a plain signing secret (32 hex) cannot pass.
  bot_token_ciphertext       text CHECK (bot_token_ciphertext ~ '^(v[2-9]\.)?[A-Za-z0-9+/]+={0,2}$'
                                         AND char_length(bot_token_ciphertext) BETWEEN 60 AND 4096),
  bot_token_hint             text CHECK (char_length(bot_token_hint) BETWEEN 1 AND 4),
  signing_secret_ciphertext  text CHECK (signing_secret_ciphertext ~ '^(v[2-9]\.)?[A-Za-z0-9+/]+={0,2}$'
                                         AND char_length(signing_secret_ciphertext) BETWEEN 60 AND 4096),
  signing_secret_hint        text CHECK (char_length(signing_secret_hint) BETWEEN 1 AND 4),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  updated_by                 uuid,
  CONSTRAINT workspace_slack_secrets_token_pair CHECK ((bot_token_ciphertext IS NULL) = (bot_token_hint IS NULL)),
  CONSTRAINT workspace_slack_secrets_signing_pair CHECK ((signing_secret_ciphertext IS NULL) = (signing_secret_hint IS NULL))
);

ALTER TABLE public.workspace_slack_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_slack_secrets FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.workspace_slack_secrets FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.workspace_slack_secrets TO service_role;

COMMENT ON TABLE public.workspace_slack_secrets IS
  '0162: a company''s Slack bot token and signing secret, AES-256-GCM ciphertext under the WILSON_SLACK_KEY_SECRET Edge secret (never in Postgres, so a dump carries ciphertext it cannot open). Set and clear only, never read back: clients see the hints, through the slack-settings Edge Function. Server only: RLS forced, zero policies.';

-- ── 3. slack_identities ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.slack_identities (
  workspace_id   uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  team_id        text NOT NULL CHECK (team_id ~ '^T[A-Z0-9]{2,30}$'),
  slack_user_id  text NOT NULL CHECK (slack_user_id ~ '^[UW][A-Z0-9]{2,30}$'),
  user_id        uuid NOT NULL,
  via            text NOT NULL CHECK (via IN ('email', 'admin')),
  proposed_at    timestamptz NOT NULL DEFAULT now(),
  -- NULL: proposed by the email match and not usable until the person says
  -- yes while signed in. An admin's hand link is confirmed at once.
  confirmed_at   timestamptz,
  -- The person said no (or later unlinked themselves): never proposed again;
  -- an admin can still link by hand.
  declined_at    timestamptz,
  linked_by      uuid,
  PRIMARY KEY (workspace_id, team_id, slack_user_id),
  -- Leaving the company removes the link.
  CONSTRAINT slack_identities_member_fk FOREIGN KEY (workspace_id, user_id)
    REFERENCES public.workspace_members (workspace_id, user_id) ON DELETE CASCADE,
  CONSTRAINT slack_identities_one_answer CHECK (NOT (confirmed_at IS NOT NULL AND declined_at IS NOT NULL)),
  CONSTRAINT slack_identities_admin_confirmed CHECK (via = 'email' OR confirmed_at IS NOT NULL OR declined_at IS NOT NULL)
);

-- One Slack account per WILSON account in a Slack workspace (declined rows aside).
CREATE UNIQUE INDEX IF NOT EXISTS slack_identities_one_per_user
  ON public.slack_identities (workspace_id, team_id, user_id) WHERE declined_at IS NULL;

ALTER TABLE public.slack_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.slack_identities FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.slack_identities FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.slack_identities TO service_role;

COMMENT ON TABLE public.slack_identities IS
  '0162: a Slack person (team_id, slack_user_id) to a WILSON account. The email match proposes (confirmed_at NULL, not usable); the person confirms through slack_identity_answer while signed in, or an admin links by hand (via admin, confirmed at once). Only ids: no email, no name. Server only: RLS forced, zero policies.';

-- ── 4. slack_events_seen ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.slack_events_seen (
  workspace_id  uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  event_id      text NOT NULL CHECK (event_id ~ '^[A-Za-z0-9]{4,64}$'),
  received_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, event_id)
);

CREATE INDEX IF NOT EXISTS slack_events_seen_age ON public.slack_events_seen (workspace_id, received_at);

ALTER TABLE public.slack_events_seen ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.slack_events_seen FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.slack_events_seen FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.slack_events_seen TO service_role;

COMMENT ON TABLE public.slack_events_seen IS
  '0162: Slack event ids already taken by the slack-events Edge Function (slack_event_claim), so Slack''s retries and a replayed request run nothing twice. Two days kept. Server only: RLS forced, zero policies.';

-- ── 5. slack_channels ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.slack_channels (
  workspace_id      uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  slack_channel_id  text NOT NULL CHECK (slack_channel_id ~ '^[CG][A-Z0-9]{2,30}$'),
  name              text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  is_private        boolean NOT NULL DEFAULT false,
  synced_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, slack_channel_id)
);

ALTER TABLE public.slack_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.slack_channels FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.slack_channels FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.slack_channels TO authenticated;
GRANT ALL ON public.slack_channels TO service_role;

-- Read only, and only the caller's current company. A private channel's name
-- is an admin's to see. The helpers sit in sub-selects of constants, so each
-- runs once per statement, not once per row.
DROP POLICY IF EXISTS slack_channels_select ON public.slack_channels;
CREATE POLICY slack_channels_select ON public.slack_channels
  FOR SELECT TO authenticated
  USING (
    workspace_id = public.current_workspace_id()
    AND (SELECT public.has_active_membership(public.current_workspace_id()))
    AND (NOT is_private OR (SELECT public.is_live_workspace_admin(public.current_workspace_id())))
  );

COMMENT ON TABLE public.slack_channels IS
  '0162: the Slack channels WILSON is a member of, as the last sync reported them, for the channel pickers. Read: active members of the company (public channels) and live admins (private ones too). Written by the slack-settings Edge Function only.';

-- ── 6. Functions ─────────────────────────────────────────────────────────────

-- The claims a Slack turn runs under, made at the moment of the turn and never
-- stored. NULL unless the company's Slack is switched on, the company is not
-- suspended, the person's account can sign in (not deleted, not banned), and
-- the person holds a CONFIRMED link to its connected Slack workspace (a
-- proposal, a declined link or a link to a Slack workspace the company has
-- since left gives nothing). Then WILSON's own hook decides the claims, exactly as at a
-- sign-in, with the company asked for as the active one: it reads the LIVE
-- membership rows, so a removed or deactivated person makes it pick another
-- company (or none) and this answers NULL, and a demoted admin's role is the
-- new one at once. aal is aal1 whatever the person holds in the app (Slack is
-- not a second factor), and no operator flag rides Slack.
CREATE OR REPLACE FUNCTION public.assistant_claims_for(p_user uuid, p_workspace uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_claims jsonb;
BEGIN
  IF p_user IS NULL OR p_workspace IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM public.slack_identities i
      JOIN public.workspace_slack s
        ON s.workspace_id = i.workspace_id AND s.team_id = i.team_id
      JOIN public.workspaces w
        ON w.id = i.workspace_id AND w.deleted_at IS NULL
      JOIN auth.users u
        ON u.id = i.user_id AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
     WHERE i.workspace_id = p_workspace
       AND i.user_id = p_user
       AND i.confirmed_at IS NOT NULL
       AND i.declined_at IS NULL
       AND s.enabled
  ) THEN
    RETURN NULL;
  END IF;
  v_claims := public.custom_access_token_hook(jsonb_build_object(
    'user_id', p_user,
    'claims', jsonb_build_object(
      'sub', p_user::text,
      'role', 'authenticated',
      'aud', 'authenticated',
      'aal', 'aal1',
      'app_metadata', jsonb_build_object('workspace_id', p_workspace::text)
    )
  )) -> 'claims';
  IF v_claims IS NULL OR (v_claims #>> '{app_metadata,workspace_id}') IS DISTINCT FROM p_workspace::text THEN
    RETURN NULL;
  END IF;
  v_claims := jsonb_set(v_claims, '{aal}', '"aal1"'::jsonb, true);
  v_claims := jsonb_set(v_claims, '{app_metadata,is_platform_operator}', 'false'::jsonb, true);
  RETURN v_claims;
END;
$$;

REVOKE ALL ON FUNCTION public.assistant_claims_for(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assistant_claims_for(uuid, uuid) TO service_role;

COMMENT ON FUNCTION public.assistant_claims_for(uuid, uuid) IS
  '0162: the claims a Slack turn of the assistant runs under, from custom_access_token_hook for that person with the company as the active one, read live at the turn; NULL unless the company''s Slack is switched on, the person holds a confirmed link to its connected Slack workspace, and the person is a live member of the company; aal always aal1, is_platform_operator always false. Service role only.';

-- The email match, for many Slack people at once (the sync reads a whole Slack
-- workspace in one call). p_people is a JSON array of {"slack": <user id>,
-- "email": <Slack's confirmed email>}, at most 2,000. For each Slack person it
-- answers the one active member of the company whose confirmed sign-in email
-- is that email, and leaves out everyone else: no member; more than one (sign-in
-- emails that differ by case only, which GoTrue's unique index allows); an
-- unconfirmed, deleted or banned account; an address WILSON synthesized for an
-- account made without one (admin-create-user: a domain of WILSON's own that
-- no person reads). A match only feeds a PROPOSAL; no email is stored.
CREATE OR REPLACE FUNCTION public.slack_match_members(p_workspace uuid, p_people jsonb)
RETURNS TABLE (slack_user_id text, user_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_workspace IS NULL OR p_people IS NULL OR jsonb_typeof(p_people) <> 'array' THEN
    RETURN;
  END IF;
  IF jsonb_array_length(p_people) > 2000 THEN
    RAISE EXCEPTION 'slack_match_members: at most 2000 people a call' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH asked AS (
    SELECT DISTINCT x.slack AS slack_user_id, lower(btrim(x.email)) AS email
      FROM jsonb_to_recordset(p_people) AS x(slack text, email text)
     WHERE x.slack ~ '^[UW][A-Z0-9]{2,30}$'
       AND lower(btrim(x.email)) ~ '^[^@[:space:]]+@[^@[:space:]]+$'
       -- Addresses WILSON synthesizes for accounts made without one: the list in
       -- operator-workspaces (SYNTHESIZED_SUFFIXES); a test keeps the two equal.
       AND right(lower(btrim(x.email)), char_length('@wilson.invalid')) <> '@wilson.invalid'
       AND right(lower(btrim(x.email)), char_length('@mail.petalstudios.co')) <> '@mail.petalstudios.co'
  ), members AS (
    SELECT wm.user_id AS uid, lower(btrim(u.email)) AS email
      FROM public.workspace_members wm
      JOIN auth.users u ON u.id = wm.user_id
     WHERE wm.workspace_id = p_workspace
       AND wm.is_active
       AND u.email_confirmed_at IS NOT NULL
       AND u.deleted_at IS NULL
       AND (u.banned_until IS NULL OR u.banned_until <= now())
  )
  , pairs AS (
    SELECT a.slack_user_id, (array_agg(m.uid))[1] AS uid
      FROM asked a
      JOIN members m ON m.email = a.email
     GROUP BY a.slack_user_id
    HAVING count(DISTINCT m.uid) = 1
  )
  -- One member, one Slack person: a member two Slack people match is left out.
  SELECT p.slack_user_id, p.uid
    FROM pairs p
   WHERE (SELECT count(*) FROM pairs q WHERE q.uid = p.uid) = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.slack_match_members(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.slack_match_members(uuid, jsonb) TO service_role;

COMMENT ON FUNCTION public.slack_match_members(uuid, jsonb) IS
  '0162: for each {slack, email} given, the single active member of the company whose confirmed sign-in email equals it (lower-cased, trimmed); none, several, unconfirmed, deleted, banned and synthesized addresses are left out. At most 2,000 a call. It only feeds a PROPOSAL in slack_identities. Service role only; no email is stored.';

-- Take a Slack event id once. Clears the company's ids older than two days
-- first, so the table needs no timer.
CREATE OR REPLACE FUNCTION public.slack_event_claim(p_workspace uuid, p_event_id text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.slack_events_seen
   WHERE workspace_id = p_workspace
     AND received_at < now() - interval '2 days';
  INSERT INTO public.slack_events_seen (workspace_id, event_id)
  VALUES (p_workspace, p_event_id)
  ON CONFLICT (workspace_id, event_id) DO NOTHING;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.slack_event_claim(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.slack_event_claim(uuid, text) TO service_role;

-- The card's stamps. A delivery of the same kind as the last is written at
-- most once a minute (a flood of forged requests must not hold the row); a
-- change of kind is written at once, so the status line never lags.
CREATE OR REPLACE FUNCTION public.slack_note_delivery(p_workspace uuid, p_ok boolean)
RETURNS void
LANGUAGE sql
VOLATILE
SET search_path = public
AS $$
  UPDATE public.workspace_slack s
     SET last_delivery_at = CASE WHEN p_ok THEN now() ELSE s.last_delivery_at END,
         last_refused_at  = CASE WHEN p_ok THEN s.last_refused_at ELSE now() END
   WHERE s.workspace_id = p_workspace
     AND CASE WHEN p_ok THEN
           s.last_delivery_at IS NULL
           OR s.last_delivery_at < now() - interval '1 minute'
           OR (s.last_refused_at IS NOT NULL AND s.last_refused_at >= s.last_delivery_at)
         ELSE
           s.last_refused_at IS NULL
           OR s.last_refused_at < now() - interval '1 minute'
           OR (s.last_delivery_at IS NOT NULL AND s.last_delivery_at >= s.last_refused_at)
         END;
$$;

REVOKE ALL ON FUNCTION public.slack_note_delivery(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.slack_note_delivery(uuid, boolean) TO service_role;

-- A person's own Slack links and proposals, in their current company.
CREATE OR REPLACE FUNCTION public.slack_identity_mine()
RETURNS TABLE (slack_user_id text, team_name text, state text, proposed_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT i.slack_user_id,
         s.team_name,
         CASE WHEN i.confirmed_at IS NOT NULL THEN 'linked' ELSE 'waiting' END,
         i.proposed_at
    FROM public.slack_identities i
    JOIN public.workspace_slack s
      ON s.workspace_id = i.workspace_id AND s.team_id = i.team_id
   WHERE i.workspace_id = public.current_workspace_id()
     AND i.user_id = auth.uid()
     AND i.declined_at IS NULL
     AND public.has_active_membership(i.workspace_id)
   ORDER BY i.proposed_at;
$$;

REVOKE ALL ON FUNCTION public.slack_identity_mine() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.slack_identity_mine() TO authenticated, service_role;

-- The person's answer to their own proposal: yes confirms it; no sets it
-- aside for good (and, on a link already confirmed, unlinks it). Only the
-- caller's own row, in their current company's connected Slack workspace,
-- while they are an active member.
CREATE OR REPLACE FUNCTION public.slack_identity_answer(p_slack_user_id text, p_yes boolean)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ws   uuid := public.current_workspace_id();
  v_uid  uuid := auth.uid();
  v_team text;
BEGIN
  IF v_ws IS NULL OR v_uid IS NULL OR p_yes IS NULL OR p_slack_user_id IS NULL
     OR NOT public.has_active_membership(v_ws) THEN
    RETURN 'not_found';
  END IF;
  SELECT team_id INTO v_team FROM public.workspace_slack WHERE workspace_id = v_ws;
  IF v_team IS NULL THEN
    RETURN 'not_found';
  END IF;
  IF p_yes THEN
    UPDATE public.slack_identities
       SET confirmed_at = now()
     WHERE workspace_id = v_ws AND team_id = v_team AND slack_user_id = p_slack_user_id
       AND user_id = v_uid AND confirmed_at IS NULL AND declined_at IS NULL;
    RETURN CASE WHEN FOUND THEN 'linked' ELSE 'not_found' END;
  END IF;
  UPDATE public.slack_identities
     SET declined_at = now(), confirmed_at = NULL
   WHERE workspace_id = v_ws AND team_id = v_team AND slack_user_id = p_slack_user_id
     AND user_id = v_uid AND declined_at IS NULL;
  RETURN CASE WHEN FOUND THEN 'declined' ELSE 'not_found' END;
END;
$$;

REVOKE ALL ON FUNCTION public.slack_identity_answer(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.slack_identity_answer(text, boolean) TO authenticated, service_role;

-- The admin's save, in ONE transaction (slack-settings `set`): never half
-- saved. With a token (p_team_id set, already tested with Slack by the
-- caller): the connection names that Slack workspace; a change of Slack
-- workspace forgets what was learnt of the old one (switch off, leads
-- channel, stamps, the synced channels) and its signing secret too, unless a
-- new one comes in the same save. A Slack workspace already another
-- company's is refused by team_id's UNIQUE (23505). Without a token: the
-- signing secret alone, refused ('not_connected', P0001) when no token is
-- saved; a new signing secret starts the line afresh (last_refused_at NULL).
-- Answers what the card needs, so the caller never re-reads.
CREATE OR REPLACE FUNCTION public.slack_connection_save(
  p_workspace uuid, p_actor uuid,
  p_team_id text, p_team_name text, p_bot_user_id text,
  p_token_ciphertext text, p_token_hint text,
  p_signing_ciphertext text, p_signing_hint text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SET search_path = public
AS $$
DECLARE
  v_old   public.workspace_slack%ROWTYPE;
  v_moved boolean := false;
  v_row   public.workspace_slack%ROWTYPE;
  v_sec   public.workspace_slack_secrets%ROWTYPE;
BEGIN
  SELECT * INTO v_old FROM public.workspace_slack WHERE workspace_id = p_workspace FOR UPDATE;
  IF p_token_ciphertext IS NOT NULL THEN
    v_moved := v_old.team_id IS NOT NULL AND v_old.team_id IS DISTINCT FROM p_team_id;
    INSERT INTO public.workspace_slack AS s (workspace_id, team_id, team_name, bot_user_id, last_ok_at, updated_at, updated_by)
    VALUES (p_workspace, p_team_id, p_team_name, p_bot_user_id, now(), now(), p_actor)
    ON CONFLICT (workspace_id) DO UPDATE SET
      team_id = EXCLUDED.team_id, team_name = EXCLUDED.team_name, bot_user_id = EXCLUDED.bot_user_id,
      last_ok_at = now(), last_error_code = NULL, last_error_at = NULL,
      updated_at = now(), updated_by = p_actor,
      enabled          = CASE WHEN v_moved THEN false ELSE s.enabled END,
      leads_channel_id = CASE WHEN v_moved THEN NULL ELSE s.leads_channel_id END,
      leads_open       = CASE WHEN v_moved THEN NULL ELSE s.leads_open END,
      leads_not_admins = CASE WHEN v_moved THEN NULL ELSE s.leads_not_admins END,
      leads_checked_at = CASE WHEN v_moved THEN NULL ELSE s.leads_checked_at END,
      synced_at        = CASE WHEN v_moved THEN NULL ELSE s.synced_at END,
      last_delivery_at = CASE WHEN v_moved THEN NULL ELSE s.last_delivery_at END,
      last_refused_at  = CASE WHEN v_moved OR p_signing_ciphertext IS NOT NULL THEN NULL ELSE s.last_refused_at END;
    INSERT INTO public.workspace_slack_secrets AS k (workspace_id, bot_token_ciphertext, bot_token_hint,
                                                     signing_secret_ciphertext, signing_secret_hint, updated_at, updated_by)
    VALUES (p_workspace, p_token_ciphertext, p_token_hint, p_signing_ciphertext, p_signing_hint, now(), p_actor)
    ON CONFLICT (workspace_id) DO UPDATE SET
      bot_token_ciphertext = EXCLUDED.bot_token_ciphertext, bot_token_hint = EXCLUDED.bot_token_hint,
      signing_secret_ciphertext = CASE WHEN p_signing_ciphertext IS NOT NULL THEN EXCLUDED.signing_secret_ciphertext
                                       WHEN v_moved THEN NULL ELSE k.signing_secret_ciphertext END,
      signing_secret_hint       = CASE WHEN p_signing_ciphertext IS NOT NULL THEN EXCLUDED.signing_secret_hint
                                       WHEN v_moved THEN NULL ELSE k.signing_secret_hint END,
      updated_at = now(), updated_by = p_actor;
    IF v_moved THEN
      DELETE FROM public.slack_channels WHERE workspace_id = p_workspace;
    END IF;
  ELSE
    IF p_signing_ciphertext IS NULL THEN
      RAISE EXCEPTION 'nothing to save' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_sec FROM public.workspace_slack_secrets WHERE workspace_id = p_workspace FOR UPDATE;
    IF v_old.team_id IS NULL OR v_sec.bot_token_ciphertext IS NULL THEN
      RAISE EXCEPTION 'not_connected' USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.workspace_slack_secrets
       SET signing_secret_ciphertext = p_signing_ciphertext, signing_secret_hint = p_signing_hint,
           updated_at = now(), updated_by = p_actor
     WHERE workspace_id = p_workspace;
    UPDATE public.workspace_slack
       SET last_refused_at = NULL, updated_at = now(), updated_by = p_actor
     WHERE workspace_id = p_workspace;
  END IF;
  SELECT * INTO v_row FROM public.workspace_slack WHERE workspace_id = p_workspace;
  SELECT * INTO v_sec FROM public.workspace_slack_secrets WHERE workspace_id = p_workspace;
  RETURN jsonb_build_object(
    'team_id', v_row.team_id, 'team_name', v_row.team_name, 'moved', v_moved,
    'bot_token_hint', v_sec.bot_token_hint, 'signing_secret_hint', v_sec.signing_secret_hint,
    'has_token', v_sec.bot_token_ciphertext IS NOT NULL, 'has_signing', v_sec.signing_secret_ciphertext IS NOT NULL,
    'last_delivery_at', v_row.last_delivery_at, 'last_refused_at', v_row.last_refused_at,
    'last_error_code', v_row.last_error_code);
END;
$$;

REVOKE ALL ON FUNCTION public.slack_connection_save(uuid, uuid, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.slack_connection_save(uuid, uuid, text, text, text, text, text, text, text) TO service_role;

-- The admin's disconnect (slack-settings `clear`), in ONE transaction: both
-- secrets gone, the connection's facts emptied, the switch off, the synced
-- channels gone. People's links and channels' links are kept.
CREATE OR REPLACE FUNCTION public.slack_connection_clear(p_workspace uuid, p_actor uuid)
RETURNS void
LANGUAGE sql
VOLATILE
SET search_path = public
AS $$
  DELETE FROM public.workspace_slack_secrets WHERE workspace_id = p_workspace;
  UPDATE public.workspace_slack
     SET team_id = NULL, team_name = NULL, bot_user_id = NULL, enabled = false,
         leads_channel_id = NULL, leads_open = NULL, leads_not_admins = NULL, leads_checked_at = NULL,
         last_delivery_at = NULL, last_refused_at = NULL, last_error_code = NULL, last_error_at = NULL,
         last_ok_at = NULL, synced_at = NULL, updated_at = now(), updated_by = p_actor
   WHERE workspace_id = p_workspace;
  DELETE FROM public.slack_channels WHERE workspace_id = p_workspace;
$$;

REVOKE ALL ON FUNCTION public.slack_connection_clear(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.slack_connection_clear(uuid, uuid) TO service_role;

-- An admin links a Slack person by hand (slack-settings `link`), in ONE
-- statement's worth of decisions, so two admins at once cannot both win.
-- 'linked': a new confirmed link, a declined row replaced, or the same
-- person's waiting proposal confirmed. 'already_linked': the Slack person or
-- the WILSON account already holds another live (not declined) link.
CREATE OR REPLACE FUNCTION public.slack_identity_link(
  p_workspace uuid, p_team text, p_slack_user_id text, p_user uuid, p_actor uuid
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SET search_path = public
AS $$
DECLARE
  v_row public.slack_identities%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.slack_identities
   WHERE workspace_id = p_workspace AND team_id = p_team AND slack_user_id = p_slack_user_id
   FOR UPDATE;
  IF FOUND AND v_row.declined_at IS NULL THEN
    IF v_row.user_id = p_user AND v_row.confirmed_at IS NULL THEN
      UPDATE public.slack_identities SET confirmed_at = now(), linked_by = p_actor
       WHERE workspace_id = p_workspace AND team_id = p_team AND slack_user_id = p_slack_user_id;
      RETURN 'linked';
    END IF;
    RETURN 'already_linked';
  END IF;
  IF EXISTS (SELECT 1 FROM public.slack_identities
              WHERE workspace_id = p_workspace AND team_id = p_team AND user_id = p_user
                AND declined_at IS NULL AND slack_user_id <> p_slack_user_id) THEN
    RETURN 'already_linked';
  END IF;
  IF FOUND THEN
    UPDATE public.slack_identities
       SET user_id = p_user, via = 'admin', proposed_at = now(), confirmed_at = now(), declined_at = NULL, linked_by = p_actor
     WHERE workspace_id = p_workspace AND team_id = p_team AND slack_user_id = p_slack_user_id;
  ELSE
    INSERT INTO public.slack_identities (workspace_id, team_id, slack_user_id, user_id, via, confirmed_at, linked_by)
    VALUES (p_workspace, p_team, p_slack_user_id, p_user, 'admin', now(), p_actor);
  END IF;
  RETURN 'linked';
EXCEPTION WHEN unique_violation THEN
  RETURN 'already_linked';
END;
$$;

REVOKE ALL ON FUNCTION public.slack_identity_link(uuid, text, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.slack_identity_link(uuid, text, text, uuid, uuid) TO service_role;

-- ── 7. Post-conditions ───────────────────────────────────────────────────────
DO $post$
DECLARE
  v_bad text;
BEGIN
  -- Row security on AND forced on all five.
  SELECT string_agg(c.relname, ', ') INTO v_bad
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN ('workspace_slack', 'workspace_slack_secrets', 'slack_identities', 'slack_events_seen', 'slack_channels')
     AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0162 post-condition: row security is not on and forced for %', v_bad;
  END IF;
  -- The four server tables have NO policy: a policy there is a client path to
  -- a secret, an identity or the card's facts.
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO v_bad
    FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename IN ('workspace_slack', 'workspace_slack_secrets', 'slack_identities', 'slack_events_seen');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0162 post-condition: a server-only table has a policy: %', v_bad;
  END IF;
  -- slack_channels has exactly its one read policy.
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'slack_channels') <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'slack_channels'
                     AND policyname = 'slack_channels_select' AND cmd = 'SELECT') THEN
    RAISE EXCEPTION '0162 post-condition: slack_channels must have exactly the policy slack_channels_select (SELECT)';
  END IF;
  -- No client role holds a privilege on the server tables, and only SELECT on slack_channels.
  IF has_table_privilege('authenticated', 'public.workspace_slack_secrets', 'SELECT')
     OR has_table_privilege('authenticated', 'public.workspace_slack', 'SELECT')
     OR has_table_privilege('authenticated', 'public.slack_identities', 'SELECT')
     OR has_table_privilege('authenticated', 'public.slack_events_seen', 'SELECT')
     OR has_table_privilege('anon', 'public.slack_channels', 'SELECT')
     OR has_table_privilege('authenticated', 'public.slack_channels', 'INSERT')
     OR has_table_privilege('authenticated', 'public.slack_channels', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.slack_channels', 'DELETE') THEN
    RAISE EXCEPTION '0162 post-condition: a client role holds a privilege it must not have on a Slack table';
  END IF;
  -- The four service functions are the service role's alone.
  IF has_function_privilege('authenticated', 'public.assistant_claims_for(uuid, uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.assistant_claims_for(uuid, uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.slack_match_members(uuid, jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.slack_match_members(uuid, jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.slack_event_claim(uuid, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.slack_note_delivery(uuid, boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.slack_identity_mine()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.slack_connection_save(uuid, uuid, text, text, text, text, text, text, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.slack_connection_clear(uuid, uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.slack_identity_link(uuid, text, text, uuid, uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.slack_identity_answer(text, boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION '0162 post-condition: a Slack function is executable by a role that must not call it';
  END IF;
END
$post$;
