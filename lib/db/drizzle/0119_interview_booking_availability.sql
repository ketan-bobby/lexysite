-- Additive rollout. Old grants fail closed until staff issue a fresh link.
ALTER TABLE interview_booking_links ADD COLUMN IF NOT EXISTS calendar_owner_id text;
ALTER TABLE interview_booking_links ADD COLUMN IF NOT EXISTS calendar_mailbox_hash text;
CREATE TABLE IF NOT EXISTS interview_booking_claims (
  schedule_id text PRIMARY KEY REFERENCES interview_schedules(id) ON DELETE CASCADE,
  calendar_owner_id text NOT NULL,
  calendar_mailbox_hash text
);
ALTER TABLE interview_booking_claims ADD COLUMN IF NOT EXISTS calendar_mailbox_hash text;
ALTER TABLE interview_booking_claims ADD COLUMN IF NOT EXISTS resources text[] NOT NULL DEFAULT '{}';
ALTER TABLE interview_booking_claims ADD COLUMN IF NOT EXISTS buffer_minutes integer NOT NULL DEFAULT 0;
UPDATE interview_booking_claims
  SET resources=ARRAY['owner:' || calendar_owner_id] ||
    CASE WHEN calendar_mailbox_hash IS NULL THEN '{}'::text[]
      ELSE ARRAY['mailbox:' || calendar_mailbox_hash] END
  WHERE cardinality(resources)=0;
CREATE INDEX IF NOT EXISTS interview_booking_claims_owner_idx
  ON interview_booking_claims(calendar_owner_id);
CREATE INDEX IF NOT EXISTS interview_booking_claims_mailbox_idx
  ON interview_booking_claims(calendar_mailbox_hash);
ALTER TABLE interview_booking_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE interview_booking_claims FORCE ROW LEVEL SECURITY;
REVOKE ALL ON interview_booking_claims FROM PUBLIC, lexy_app;

-- Interviewer and panel changes are new authority, even after change/back.
CREATE OR REPLACE FUNCTION public.lexy_invalidate_booking_calendar_authority()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public AS $$
BEGIN
  IF ROW(OLD.interviewer_id,OLD.panel_revision)
     IS DISTINCT FROM ROW(NEW.interviewer_id,NEW.panel_revision) THEN
    DELETE FROM public.interview_booking_links WHERE schedule_id=OLD.id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.lexy_invalidate_booking_calendar_authority() FROM PUBLIC, lexy_app;
CREATE OR REPLACE TRIGGER lexy_booking_calendar_authority
  AFTER UPDATE ON interview_schedules FOR EACH ROW
  EXECUTE FUNCTION public.lexy_invalidate_booking_calendar_authority();
