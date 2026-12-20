# Helpdesk services

The standalone app uses two functions in the Portfolio Supabase project. Configure their allowed frontend origin through `HELPDESK_ALLOWED_ORIGINS`. The published URLs are set in the `team-api` and `guest-api` meta tags in `docs/index.html`.

- `helpdesk-teams` uses Supabase Auth for password sign-in and session refresh. Staff user names are mapped to internal email aliases for Auth. The app does not send email to these aliases. Registration uses trusted Auth app metadata to provision a workspace or redeem an invitation within the database transaction. The service role calls the team RPC. The RPC checks the validated session and requires a workspace membership on each team operation. Password recovery verifies and rotates a hashed recovery key, updates the managed password, and ends older sessions.
- `helpdesk-queue` powers the separate, no-account trial. The browser holds a randomly generated guest key. The database stores the hash and keeps each guest queue isolated. Queues are accessible for 30 days after the last saved change. The backend removes expired queues when new ones are created.

Both use the platform-injected API keys only on the server. Staff and guest data are stored in separate private schemas and neither schema nor RPC is directly accessible to client roles. Team tickets use a revision for concurrent edits and request IDs for idempotent ticket and comment creation.
