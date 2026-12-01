-- Additive private QOR dispatch receipts. Apply after 0116 and 0117.
-- The existing QOR exact terminal scrub requires every new field to be NULL.
ALTER TABLE public.qor_interview_requests
  ADD COLUMN IF NOT EXISTS draft_job_id text,
  ADD COLUMN IF NOT EXISTS draft_candidate_id text,
  ADD COLUMN IF NOT EXISTS invitation_attempt_id uuid,
  ADD COLUMN IF NOT EXISTS invitation_dispatch_state text,
  ADD COLUMN IF NOT EXISTS invitation_provider_id text,
  ADD COLUMN IF NOT EXISTS invitation_dispatched_by text,
  ADD COLUMN IF NOT EXISTS invitation_dispatch_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid='public.qor_interview_requests'::regclass
      AND conname='qor_invitation_dispatch_state_check') THEN
    ALTER TABLE public.qor_interview_requests
      ADD CONSTRAINT qor_invitation_dispatch_state_check
      CHECK (invitation_dispatch_state IS NULL OR
        invitation_dispatch_state IN ('claimed','provider_accepted','review_required','simulated'));
  END IF;
END $$;

-- A draft reference is private subject linkage too, even before a native
-- session exists. Share the canonical candidate/erasure lock and fail closed.
CREATE OR REPLACE FUNCTION public.lexy_qor_draft_candidate_barrier()
RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.erased_at IS NULL AND NEW.draft_candidate_id IS NOT NULL THEN
    PERFORM public.lexy_assert_candidate_active(NEW.draft_candidate_id);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.lexy_qor_draft_candidate_barrier() FROM PUBLIC;
DROP TRIGGER IF EXISTS qor_draft_candidate_erasure_barrier ON public.qor_interview_requests;
CREATE TRIGGER qor_draft_candidate_erasure_barrier
BEFORE INSERT OR UPDATE OF draft_candidate_id ON public.qor_interview_requests
FOR EACH ROW EXECUTE FUNCTION public.lexy_qor_draft_candidate_barrier();
