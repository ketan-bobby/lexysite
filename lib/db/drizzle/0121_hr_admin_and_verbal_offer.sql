-- Add dedicated HR Admin role and Verbal Offer Accepted pipeline stage.
-- Safe to run multiple times (IF NOT EXISTS).
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'hr_admin';
ALTER TYPE application_stage ADD VALUE IF NOT EXISTS 'verbal_offer_accepted';
