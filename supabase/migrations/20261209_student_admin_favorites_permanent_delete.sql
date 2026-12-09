-- ==============================================================================
-- NAATYAVEDAM LIBRARY: MIGRATION — FAVORITES SYNC, STUDENT LIBRARY ADMIN,
-- SAFE PERMANENT DELETION, AND PROGRAM AUDIO POLICIES
-- ==============================================================================
-- NOTE: Review and run in Supabase SQL Editor against development first, then
-- apply cleanly to production only after local verification and user approval.

-- 1. Ensure public.program_audio table exists cleanly
CREATE TABLE IF NOT EXISTS public.program_audio (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  program_id UUID NOT NULL REFERENCES public.programs(id) ON DELETE CASCADE,
  display_title TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  file_format TEXT NOT NULL,
  file_size BIGINT NOT NULL DEFAULT 0,
  duration NUMERIC,
  uploaded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_deleted BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS idx_program_audio_program ON public.program_audio(program_id);
ALTER TABLE public.program_audio ENABLE ROW LEVEL SECURITY;

-- 2. Allow PERMANENT_DELETE in activity_logs CHECK constraint if present
DO $$
DECLARE
  v_constraint TEXT;
BEGIN
  SELECT conname INTO v_constraint
  FROM pg_constraint
  WHERE conrelid = 'public.activity_logs'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%action_type%';

  IF v_constraint IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.activity_logs DROP CONSTRAINT %I', v_constraint);
  END IF;

  ALTER TABLE public.activity_logs
    ADD CONSTRAINT activity_logs_action_type_check CHECK (
      action_type IN (
        'UPLOAD',
        'RENAME',
        'DELETE',
        'PERMANENT_DELETE',
        'RESTORE',
        'FAVORITE',
        'UNFAVORITE',
        'DOWNLOAD',
        'LOGIN',
        'LOGOUT',
        'ACCOUNT_APPROVED',
        'ACCOUNT_REJECTED'
      )
    ) NOT VALID;
EXCEPTION WHEN undefined_table THEN
  NULL;
END $$;

-- 3. Fix USER_FAVORITES RLS policies (ensuring full SELECT / INSERT / UPDATE / DELETE for approved users on own rows)
ALTER TABLE public.user_favorites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_favorites_select_policy" ON public.user_favorites;
DROP POLICY IF EXISTS "user_favorites_insert_policy" ON public.user_favorites;
DROP POLICY IF EXISTS "user_favorites_update_policy" ON public.user_favorites;
DROP POLICY IF EXISTS "user_favorites_delete_policy" ON public.user_favorites;

CREATE POLICY "user_favorites_select_policy" ON public.user_favorites
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND public.is_approved());

CREATE POLICY "user_favorites_insert_policy" ON public.user_favorites
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.is_approved());

CREATE POLICY "user_favorites_update_policy" ON public.user_favorites
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND public.is_approved())
  WITH CHECK (user_id = auth.uid() AND public.is_approved());

CREATE POLICY "user_favorites_delete_policy" ON public.user_favorites
  FOR DELETE TO authenticated
  USING (user_id = auth.uid() AND public.is_approved());

-- 4. Application-Level Library Admin Permissions for ALL Approved Members (Teacher + Approved Students)
--    IMPORTANT: Account administration (approving/removing students, password resets, auth admin)
--    remains STRICTLY restricted to public.is_teacher().

-- 4.1 Enforce strict profile protection so students can NEVER escalate their role or status
DROP POLICY IF EXISTS "profiles_update_self_or_teacher" ON public.profiles;
DROP POLICY IF EXISTS "profiles_update_self_policy" ON public.profiles;
DROP POLICY IF EXISTS "profiles_teacher_manage_policy" ON public.profiles;

CREATE POLICY "profiles_update_self_policy" ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid())
  WITH CHECK (
    id = auth.uid()
    AND role = (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid())
    AND status = (SELECT p.status FROM public.profiles p WHERE p.id = auth.uid())
  );

CREATE POLICY "profiles_teacher_manage_policy" ON public.profiles
  FOR ALL TO authenticated
  USING (public.is_teacher())
  WITH CHECK (public.is_teacher());

-- 4.2 Songs: Allow all approved members (Teacher + Approved Students) to SELECT, INSERT, UPDATE, and permanently DELETE
DROP POLICY IF EXISTS "songs_delete" ON public.songs;
DROP POLICY IF EXISTS "songs_delete_policy" ON public.songs;
CREATE POLICY "songs_delete_policy" ON public.songs
  FOR DELETE TO authenticated
  USING (public.is_approved());

-- 4.3 Song Files: Allow all approved members to DELETE song_files metadata when purging a song
DROP POLICY IF EXISTS "song_files_delete" ON public.song_files;
DROP POLICY IF EXISTS "song_files_delete_policy" ON public.song_files;
CREATE POLICY "song_files_delete_policy" ON public.song_files
  FOR DELETE TO authenticated
  USING (public.is_approved());

-- 4.4 Program Audio: Full approved member permissions
DROP POLICY IF EXISTS "program_audio_select_policy" ON public.program_audio;
DROP POLICY IF EXISTS "program_audio_insert_policy" ON public.program_audio;
DROP POLICY IF EXISTS "program_audio_update_policy" ON public.program_audio;
DROP POLICY IF EXISTS "program_audio_delete_policy" ON public.program_audio;

CREATE POLICY "program_audio_select_policy" ON public.program_audio
  FOR SELECT TO authenticated
  USING (public.is_approved());

CREATE POLICY "program_audio_insert_policy" ON public.program_audio
  FOR INSERT TO authenticated
  WITH CHECK (public.is_approved());

CREATE POLICY "program_audio_update_policy" ON public.program_audio
  FOR UPDATE TO authenticated
  USING (public.is_approved())
  WITH CHECK (public.is_approved());

CREATE POLICY "program_audio_delete_policy" ON public.program_audio
  FOR DELETE TO authenticated
  USING (public.is_approved());

-- 4.5 Storage Objects: Allow all approved members to manage objects in music-library & program-audio buckets
DROP POLICY IF EXISTS "music_storage_select_policy" ON storage.objects;
DROP POLICY IF EXISTS "music_storage_insert_policy" ON storage.objects;
DROP POLICY IF EXISTS "music_storage_update_policy" ON storage.objects;
DROP POLICY IF EXISTS "music_storage_delete_policy" ON storage.objects;
DROP POLICY IF EXISTS "music_storage_select" ON storage.objects;
DROP POLICY IF EXISTS "music_storage_insert" ON storage.objects;
DROP POLICY IF EXISTS "music_storage_update" ON storage.objects;
DROP POLICY IF EXISTS "music_storage_delete" ON storage.objects;
DROP POLICY IF EXISTS "program_audio_storage_select" ON storage.objects;
DROP POLICY IF EXISTS "program_audio_storage_insert" ON storage.objects;
DROP POLICY IF EXISTS "program_audio_storage_delete" ON storage.objects;
DROP POLICY IF EXISTS "music_storage_all" ON storage.objects;

CREATE POLICY "music_storage_select_policy" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id IN ('music-library', 'program-audio') AND public.is_approved());

CREATE POLICY "music_storage_insert_policy" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id IN ('music-library', 'program-audio') AND public.is_approved());

CREATE POLICY "music_storage_update_policy" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id IN ('music-library', 'program-audio') AND public.is_approved());

CREATE POLICY "music_storage_delete_policy" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id IN ('music-library', 'program-audio') AND public.is_approved());

-- 5. Safe Atomic Permanent Delete RPC with Active Program & Shared Asset Reference Protection
CREATE OR REPLACE FUNCTION public.permanently_delete_song(p_song_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller RECORD;
  v_song RECORD;
  v_active_program_titles TEXT[];
  v_storage_paths TEXT[];
  v_safe_paths TEXT[] := ARRAY[]::TEXT[];
  v_path TEXT;
  v_other_refs INT;
BEGIN
  IF NOT public.is_approved() THEN
    RAISE EXCEPTION 'Access denied: caller is not an approved member';
  END IF;

  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  SELECT * INTO v_song FROM public.songs WHERE id = p_song_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', true, 'already_deleted', true, 'safe_storage_paths', ARRAY[]::TEXT[]);
  END IF;

  -- Check if any ACTIVE (non-deleted) program still references this song
  SELECT COALESCE(array_agg(DISTINCT p.title), ARRAY[]::TEXT[])
  INTO v_active_program_titles
  FROM public.program_items pi
  JOIN public.programs p ON p.id = pi.program_id
  WHERE pi.song_id::text = p_song_id::text
    AND p.is_deleted = false;

  IF array_length(v_active_program_titles, 1) > 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'blocked_by_programs', to_jsonb(v_active_program_titles),
      'error', 'Cannot permanently delete: this song is still used in active dance program(s).'
    );
  END IF;

  -- Collect all storage paths associated with this song
  SELECT COALESCE(array_agg(DISTINCT sf.storage_path), ARRAY[]::TEXT[])
  INTO v_storage_paths
  FROM public.song_files sf
  WHERE sf.song_id = p_song_id;

  -- Determine which storage paths are NOT shared by any other song or program audio
  FOREACH v_path IN ARRAY v_storage_paths LOOP
    SELECT
      (SELECT count(*) FROM public.song_files sf2 WHERE sf2.storage_path = v_path AND sf2.song_id != p_song_id)
      +
      (SELECT count(*) FROM public.program_audio pa WHERE pa.storage_path = v_path AND pa.is_deleted = false)
    INTO v_other_refs;

    IF COALESCE(v_other_refs, 0) = 0 THEN
      v_safe_paths := array_append(v_safe_paths, v_path);
    END IF;
  END LOOP;

  -- Remove obsolete references (program_items belonging to already-deleted programs)
  DELETE FROM public.program_items pi
  USING public.programs p
  WHERE pi.program_id = p.id
    AND p.is_deleted = true
    AND pi.song_id::text = p_song_id::text;

  -- Remove user favorites, song_files, and the song record
  DELETE FROM public.user_favorites WHERE song_id = p_song_id;
  DELETE FROM public.song_files WHERE song_id = p_song_id;
  DELETE FROM public.songs WHERE id = p_song_id;

  -- Record permanent deletion in activity logs
  INSERT INTO public.activity_logs (
    account_id,
    username,
    action_type,
    song_id,
    song_title,
    previous_value,
    new_value,
    details,
    timestamp
  ) VALUES (
    v_caller.id,
    v_caller.username,
    'PERMANENT_DELETE',
    NULL,
    v_song.title,
    'recovery_bin',
    'permanently_deleted',
    jsonb_build_object(
      'performed_by_name', v_caller.full_name,
      'deleted_song_id', p_song_id
    ),
    now()
  );

  RETURN jsonb_build_object(
    'success', true,
    'song_id', p_song_id,
    'safe_storage_paths', to_jsonb(v_safe_paths)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.permanently_delete_song(UUID) TO authenticated;
