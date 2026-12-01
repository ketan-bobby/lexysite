# Native offer action notifications

## Scope and safety

- New explicit offer actions enroll the workflow for in-app alerts. Historical
  Linx work orders are not bulk-enrolled or changed.
- Preparation goes to the designated owner; review to the designated approver;
  approved/manual-send work to the designated sender. Uncertain delivery goes
  to available owners/senders without permitting resend.
- Unavailable operators trigger recovery alerts only for eligible employer
  tenant admins. Agency/platform admins are not surrogate offer authorities.
- Alerts contain no candidate names, compensation, legal terms or response
  tokens. Current candidate privacy, compliance, application linkage and staff
  eligibility are reused; obsolete actionable alerts are removed.
- Identical pending work preserves its existing read state. Changed tasks
  receive new alerts, bound to the workflow revision as well as the saved offer
  identity/version and current designation. Background checks run every five minutes to detect staff
  availability, stale sends, expiration and governance changes.
- Notification history, unread counts and mark-read operations revalidate
  existing offer alerts against current authority before pagination or counting.
  Reassignment, revision changes, expired reviews and privacy restrictions hide
  stale actions immediately on the next request, without waiting for cleanup.
- Unavailable initial designations also alert eligible employer administrators,
  even before financial terms exist. Notification reads never enroll workflows,
  create replacement alerts, send email or mutate offer state.
- Links open the assigned Offer Inbox item or the employer work order for
  ownership/governance review. The staff bell now shows the actual unread
  count. The notification page refreshes every 30 seconds and shows load errors.
- No email channel, provider request, approval, offer delivery, employment
  confirmation or fee action is performed by notifications.
- Action URLs are environment-local paths, not hardcoded production URLs.
  Opening an old pointer loads the latest authorized state, not authority to
  act on an obsolete version; the offer endpoints retain revision checks.

## Verification

- Focused real database/HTTP controlled-offer and notification suites:
  **23 passed**, covering offer transitions and access controls alongside
  notification history, pagination and unread/read behavior.
- Checks cover future-only enrollment, exact recipient roles, idempotent replay,
  mark-read preservation, workflow revision binding, immediate reassignment/DNC
  suppression, expired review suppression, unavailable initial designations,
  ownership recovery, orphaned alert filtering before pagination and no sends.
- Frontend and API-server typechecks passed.
- Changed-source lint has no errors; the Offer Inbox has one existing
  unnecessary-hook-dependency warning.
- Both managed services restarted successfully. The API build's privacy,
  ownership, stage-change and rubric guards passed. An unauthenticated
  notification request returned 401. The preview rendered the sign-in page;
  no authenticated visual acceptance is claimed.
- No signed-in browser acceptance pass was run for this minor notification UI
  change; backend behavior, existing link consumers and frontend types were
  checked. No real candidate contact or historical Linx mutation was performed.
- Completion validation initially exposed an unrelated asynchronous-receipt
  timing assumption in the vendor-usage regression. That test now waits up
  to five seconds for its exact two completed receipts without retrying the
  transport; all 12 vendor-usage checks pass. No metering runtime behavior
  was changed.

## Remaining boundaries

This adds in-app action alerts, not provider delivery-status lookup or
email/digest reminders. Greenhouse integration and remaining real-provider/
identity evidence are separate work. Native offers remain human-operated.
