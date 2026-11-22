# Join form email notifications

Every accepted submission is stored in D1 and emailed to `timcash@gmail.com`
from `join@buildrobots.us`. Reply-To is the submitter's address. The plain-text
email includes their email, specialty, what they are building, selected roles,
message, consent version, source website and UTC submission time. The landing
page's form sends an email, what they are building (stored in the `building`
column) and one role (Investor, Builder or Policy, stored in `roles`), so its
notifications show specialty and message as not provided.

`JOIN_EMAIL` uses Cloudflare's native send-email binding. Wrangler restricts
the destination to the verified Gmail address. Email Routing must be enabled
for `buildrobots.us` and that destination must remain verified.

The contact, message and notification are saved in one transaction. Notifications
are delivered immediately, and failed sends stay in `signup_email_outbox` for
the `*/5 * * * *` scheduled handler to retry. Identical normalized submissions
share one outbox entry; changed details create another. Concurrent senders use
a two-minute claim lease. As with SMTP delivery generally, provider acceptance
followed by a failed database acknowledgement can cause a repeated email.

Existing historical contacts are not mailed automatically. Invalid and trapped
submissions never email. Local tests mock email delivery without emailing form
submitters or exporting database records.

The CI workflow detects backend-only changes and uses
`scripts/deploy-worker.mjs` with Cloudflare's `keep_assets` option. This retains
the current production website, database, limiter and secrets, restricts the
email destination, adds the retry cron, and checks that the homepage hash did
not change. A manual workflow run can choose `worker`, `site`, or `auto`.

# Utah page

`/utah/` is a static page built from `utah/index.html` and `src/utah-data.ts`.
The Worker does not render it and reads nothing from Google; `/api/utah` no
longer exists.
