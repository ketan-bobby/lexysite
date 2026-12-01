#!/bin/bash
set -e
pnpm install --frozen-lockfile
# Broad Drizzle push is intentionally unavailable: it can strip the RLS layer.
# Apply only the additive migration owned by this change.
pnpm --filter @workspace/api-server exec tsx ../../scripts/apply-outlook-calendar-sync.ts
pnpm --filter @workspace/api-server exec tsx ../../scripts/apply-interview-time-change-notes.ts
