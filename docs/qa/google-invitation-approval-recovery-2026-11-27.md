# Google invitation approval and reload recovery

The current branch already contained the staff-owned Google invitation flow,
optional write consent, shared Outlook/Google durable send claim and controlled
event transport. This verification closed two remaining gaps without changing
AI settings, creating provider events or contacting candidates.

## Changes

- Google now uses the existing exact-proposal candidate-agreement check under
  the schedule lock, before both the initial claim and an attempted-event
  mutation. A staff-set confirmed status is not candidate agreement.
- Accepted-event recovery keeps its separate rules; it does not require new
  initial-send agreement merely to inspect the original event.
- Staff reload recovery now accepts a historical ready-conference state whose
  URL has been withheld because current acceptance cannot be established.
  Approval stays disabled. A non-accepted response carrying a URL fails closed.
- Added repository-ordering checks and an intercepted reload/browser scenario
  covering both legitimate withheld-link state and a contradictory stale URL.

## Evidence

- `pnpm --filter @workspace/api-server run test:google-invitations`: 26 passed.
- `pnpm --filter @workspace/api-server run test:outlook-shared-scheduling`:
  93 passed.
- `pnpm --filter @workspace/lexy run test:google-invitation-browser`: 16 passed.
- Completion validation exposed a stale Outlook browser fixture: it lacked
  the production component's authentication providers, blocked a shared hook
  module and expected outdated delivery wording. The fixture now uses the
  real providers with intercepted synthetic session reads, allows only the
  shared hook's TypeScript assets and checks the current conservative wording.
- `pnpm run typecheck:libs`, API typecheck and frontend typecheck passed.
  Building shared declarations resolved the initial stale-declaration errors.
- The configured assisted baseline passed after repairing the Outlook fixture.
- `pnpm test:release-scheduling-postgres` passed against the independently
  verified development identity: 192 passed, one intentionally skipped
  browser-fixture mode, zero failures. The runner initially refused to start
  without that independently obtained identity, as intended.

The browser harness uses real components and generated clients against
intercepted synthetic HTTP responses, with unrelated egress blocked and no
backend proxy. Repository-ordering checks use a database-shaped fixture, not
a live database transaction; the separate scheduling release suite exercises
real PostgreSQL in its isolated private schema. These results do not prove real Google delivery,
guest-address privacy, RSVP, Meet creation, production schema rollout or
signed-in live account acceptance. Those require separately authorized
accounts and provider actions. No deployment or schema migration was performed.
