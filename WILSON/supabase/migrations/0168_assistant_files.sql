-- =============================================================================
-- 0168 — the assistant's chat files: a private bucket of WILSON's own, its
-- rules, and the list the daily sweep reads.
--
-- A file a person attaches in the pet's chat box rests here until the
-- assistant reads it, and for no longer than a day. The chat box uploads it
-- with the person's own session; the message then carries only its path; the
-- assistant's server reads it with that person's own rights for one turn.
--
--   assistant-files/  <auth user uuid>/<conversation uuid>/<file uuid>.<ext>
--
-- The kinds, sizes and the day are those of
-- supabase/functions/_shared/chatFileLimits.ts. SQL cannot import that file,
-- so the numbers below are a deliberate copy, pinned to it by
-- src/agent/chatFilesMigration.test.js (a changed number fails that test).
--
-- ── WHY THE SWEEP IS NOT A DATABASE JOB ─────────────────────────────────────
-- The obvious sweep, a pg_cron job that deletes old rows of storage.objects,
-- does not work here and would be wrong if it did. Storage refuses a direct
-- delete from its tables (trigger protect_objects_delete, function
-- storage.protect_delete: "Use the Storage API instead"), and a row deleted
-- that way would leave the file's bytes behind with nothing pointing at them.
-- The bytes are what must go. So:
--   * the database ends access through its rules at the day: the read rule
--     below refuses a file older than 24 hours to everyone, its owner
--     included, with no timer. (A link signed before then works until it
--     expires, so nothing signs links to this bucket: the chat box uploads
--     and deletes, and the assistant's server downloads with the person's
--     own session.) The write rule pins a file's time to the moment it is
--     written, so no file can be made to look younger;
--   * the Edge Function assistant-files-sweep removes the BYTES, with the
--     service role through the Storage API, reading the names from
--     assistant_files_expired() below.
-- =============================================================================

-- ── 1. The bucket ───────────────────────────────────────────────────────────
-- PRIVATE. 30 MB a file, enforced by Storage whatever the client says; the
-- ten types the chat box takes and no others, so Storage itself refuses a
-- body declared as anything else.
-- ON CONFLICT re-asserts the settings on a re-run (0053's pattern): a replay
-- can only ever restore privacy and the limits.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'assistant-files',
  'assistant-files',
  false,
  31457280,                  -- 30 MB (CHAT_FILE_LIMITS.fileBytes)
  ARRAY[
    'application/pdf',
    'image/png', 'image/jpeg', 'image/gif', 'image/webp',
    'text/plain', 'text/markdown', 'text/csv', 'text/tab-separated-values',
    'application/json'
  ]
)
ON CONFLICT (id) DO UPDATE
  SET public             = EXCLUDED.public,
      file_size_limit    = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ── 2. What a name and its metadata must be ─────────────────────────────────
-- Exactly three lower-case uuids and one known extension, the type the
-- extension implies, and the size of its kind: 30 MB a file, 7 MB an image.
-- A size or a type that Storage has not reported yet (a resumable upload
-- starting) is not held against the file: the bucket's own limit and type
-- list still apply, and the server checks the stored object again.
CREATE OR REPLACE FUNCTION public.assistant_file_ok(p_name text, p_metadata jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  WITH f AS (
    SELECT substring(
             p_name FROM
             '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
             '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
             '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
             '\.(pdf|png|jpg|gif|webp|txt|md|csv|tsv|json)$'
           ) AS ext,
           public.rabbit_object_incoming_bytes(p_metadata) AS size,
           lower(split_part(nullif(p_metadata ->> 'mimetype', ''), ';', 1)) AS mime
  ), k AS (
    SELECT ext, size, mime,
           CASE ext
             WHEN 'pdf'  THEN 'application/pdf'
             WHEN 'png'  THEN 'image/png'
             WHEN 'jpg'  THEN 'image/jpeg'
             WHEN 'gif'  THEN 'image/gif'
             WHEN 'webp' THEN 'image/webp'
             WHEN 'txt'  THEN 'text/plain'
             WHEN 'md'   THEN 'text/markdown'
             WHEN 'csv'  THEN 'text/csv'
             WHEN 'tsv'  THEN 'text/tab-separated-values'
             WHEN 'json' THEN 'application/json'
           END AS kind
      FROM f
  )
  SELECT coalesce(
           ext IS NOT NULL
           AND (mime IS NULL OR mime = kind)
           AND (size IS NULL OR (
                 size > 0
                 AND size <= 31457280                            -- 30 MB a file
                 AND (kind NOT LIKE 'image/%' OR size <= 7340032) -- 7 MB an image
               )),
           false)
    FROM k;
$$;

-- The rules call it as the signed-in person; nobody else needs it.
REVOKE ALL ON FUNCTION public.assistant_file_ok(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assistant_file_ok(text, jsonb) TO authenticated, service_role;

COMMENT ON FUNCTION public.assistant_file_ok(text, jsonb) IS
  '0168: true when a name in the assistant-files bucket is exactly '
  '<uuid>/<uuid>/<uuid>.<ext> of a kind the chat box takes, its declared type '
  'is the one the extension implies, and its declared size fits its kind. '
  'Pinned to _shared/chatFileLimits.ts by src/agent/chatFilesMigration.test.js.';

-- ── 3. The rules: a person's own first folder, and nobody else's ────────────
-- How many files the caller has stored in the last day. Definer, so the rule
-- can count without the read rule's day, and only ever the caller's own.
CREATE OR REPLACE FUNCTION public.assistant_files_today()
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT count(*)::integer
    FROM storage.objects o
   WHERE o.bucket_id = 'assistant-files'
     AND (storage.foldername(o.name))[1] = (SELECT auth.uid())::text
     AND o.created_at > now() - interval '24 hours';
$$;

REVOKE ALL ON FUNCTION public.assistant_files_today() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assistant_files_today() TO authenticated, service_role;

COMMENT ON FUNCTION public.assistant_files_today() IS
  '0168: how many files the caller has in the assistant-files bucket from the '
  'last 24 hours; the write rule allows at most 50 (CHAT_FILE_LIMITS.dayFiles).';

-- No UPDATE rule: a chat file is written once (upsert off) and never renamed
-- or overwritten, so there is no rename into another person's folder either.
-- Permissive rules OR together across the whole table, so each rule names
-- its bucket first; every other bucket's rules name theirs (suite 180
-- proves the effect by direct query as a second person).

-- The writer must be an active member of a company. Read straight from the
-- membership rows (the person's own rows are readable to them), not through
-- has_active_membership(): suite 139 counts every rule that calls that.
-- A file's time is the moment it is written (Storage leaves the default): a
-- row written with another time would escape the day. And at most 50 files of
-- one person rest here at once (CHAT_FILE_LIMITS.dayFiles).
DROP POLICY IF EXISTS assistant_files_insert ON storage.objects;
CREATE POLICY assistant_files_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'assistant-files'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND public.assistant_file_ok(name, metadata)
    AND created_at BETWEEN now() - interval '5 minutes' AND now() + interval '5 minutes'
    AND EXISTS (
      SELECT 1 FROM public.workspace_members m
       WHERE m.user_id = (SELECT auth.uid()) AND m.is_active
    )
    AND public.assistant_files_today() < 50
  );

-- The day is enforced here, at the read: a file older than 24 hours is gone
-- for every client the moment it turns a day old, whether or not the sweep
-- has removed its bytes yet. (24 hours = CHAT_FILE_LIMITS.keepHours.)
DROP POLICY IF EXISTS assistant_files_select ON storage.objects;
CREATE POLICY assistant_files_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'assistant-files'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND created_at > now() - interval '24 hours'
  );

DROP POLICY IF EXISTS assistant_files_delete ON storage.objects;
CREATE POLICY assistant_files_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'assistant-files'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

-- ── 4. What the sweep removes ───────────────────────────────────────────────
-- The names of files that turned a day old, oldest first, at most 1000 a
-- call, and of any row whose time cannot be a real upload's (none, or later
-- than an hour from now: only a service-role write could make one). The
-- service role only: the Edge Function assistant-files-sweep calls it, then
-- removes those names through the Storage API.
CREATE OR REPLACE FUNCTION public.assistant_files_expired(p_limit integer DEFAULT 500)
RETURNS TABLE (name text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT o.name
    FROM storage.objects o
   WHERE o.bucket_id = 'assistant-files'
     AND (o.created_at IS NULL
          OR o.created_at <= now() - interval '24 hours'
          OR o.created_at > now() + interval '1 hour')
   ORDER BY o.created_at NULLS FIRST, o.name
   LIMIT greatest(1, least(coalesce(p_limit, 500), 1000));
$$;

-- Supabase's default privileges give every new public function to anon and
-- authenticated: take both away by name, not only PUBLIC.
REVOKE ALL ON FUNCTION public.assistant_files_expired(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assistant_files_expired(integer) TO service_role;

COMMENT ON FUNCTION public.assistant_files_expired(integer) IS
  '0168: names in the assistant-files bucket at least 24 hours old, oldest '
  'first, at most 1000. Service role only; read by assistant-files-sweep.';

-- ── 5. Post-conditions ──────────────────────────────────────────────────────
DO $post$
DECLARE
  b storage.buckets%ROWTYPE;
  n integer;
BEGIN
  SELECT * INTO b FROM storage.buckets WHERE id = 'assistant-files';
  IF NOT FOUND OR b.public OR b.file_size_limit IS DISTINCT FROM 31457280
     OR cardinality(b.allowed_mime_types) <> 10 THEN
    RAISE EXCEPTION '0168: the assistant-files bucket is not private with its limit and ten types';
  END IF;

  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects'
     AND policyname LIKE 'assistant_files%';
  IF n <> 3 THEN
    RAISE EXCEPTION '0168: expected the three assistant_files rules, found %', n;
  END IF;

  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'storage' AND tablename = 'objects'
     AND policyname LIKE 'assistant_files%'
     AND (roles <> ARRAY['authenticated']::name[]
          OR coalesce(qual, with_check) NOT LIKE '%auth.uid()%');
  IF n <> 0 THEN
    RAISE EXCEPTION '0168: an assistant_files rule is not for signed-in people in their own folder';
  END IF;

  IF has_function_privilege('anon', 'public.assistant_files_today()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.assistant_files_today()', 'EXECUTE') THEN
    RAISE EXCEPTION '0168: assistant_files_today must be for signed-in people only';
  END IF;

  IF has_function_privilege('authenticated', 'public.assistant_files_expired(integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.assistant_files_expired(integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.assistant_files_expired(integer)', 'EXECUTE') THEN
    RAISE EXCEPTION '0168: assistant_files_expired must be the service role''s alone';
  END IF;
END
$post$;
