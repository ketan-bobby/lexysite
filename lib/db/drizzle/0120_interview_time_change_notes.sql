-- Additive rollout. Notes are private to the candidate owner and authorized staff.
ALTER TABLE interview_time_change_requests
  ADD COLUMN IF NOT EXISTS availability_notes text
  CHECK (length(availability_notes) <= 1000);
