-- Proof that a portal account controls its email address. Additive; server-only.
-- Stores a hash of the address, never the address itself.
CREATE TABLE IF NOT EXISTS candidate_email_confirmations (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email_hash text NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE candidate_email_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE candidate_email_confirmations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE candidate_email_confirmations FROM PUBLIC, lexy_app;
