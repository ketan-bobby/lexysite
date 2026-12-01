-- Additive background personal-hold sync. No changes to mailbox/email tables.
CREATE TABLE IF NOT EXISTS outlook_calendar_sync_users (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tenant_id text NOT NULL,
  mailbox_id text NOT NULL,
  home_account_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  state text NOT NULL DEFAULT 'active',
  error_code text,
  checked_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  failures integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS outlook_calendar_sync_due_idx ON outlook_calendar_sync_users(enabled, next_attempt_at);
CREATE TABLE IF NOT EXISTS outlook_calendar_sync_links (
  schedule_id text PRIMARY KEY REFERENCES interview_schedules(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES outlook_calendar_sync_users(user_id) ON DELETE CASCADE,
  tenant_id text NOT NULL,
  event_id text NOT NULL,
  native_version text NOT NULL,
  provider_revision text NOT NULL,
  start text NOT NULL,
  duration_minutes integer NOT NULL,
  state text NOT NULL DEFAULT 'active',
  error_code text,
  intent jsonb,
  checked_at timestamptz
);
CREATE INDEX IF NOT EXISTS outlook_calendar_sync_owner_idx ON outlook_calendar_sync_links(user_id, checked_at);
-- Access is exclusively through explicit owner checks in the admin service.
-- The ordinary request role cannot read another staff member's mailbox state.
ALTER TABLE outlook_calendar_sync_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE outlook_calendar_sync_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outlook_calendar_sync_users, outlook_calendar_sync_links FROM PUBLIC;
