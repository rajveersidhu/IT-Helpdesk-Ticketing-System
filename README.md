# IT Helpdesk

[Open the shared IT Helpdesk](https://rajveersidhu.github.io/IT-Helpdesk-Ticketing-System/) or [try the private guest queue](https://rajveersidhu.github.io/IT-Helpdesk-Ticketing-System/#guest).

Create a workspace, invite colleagues, and manage requests in one shared queue. Staff can file, assign, prioritize, and resolve tickets. They can add internal notes, search the queue, and review ticket activity. Workspace owners can issue or revoke one-time invitations and remove staff access. The public guest trial uses its own isolated data and keeps existing guest queues accessible.

## Staff accounts

Staff choose a username and password. Teams do not have to provide email addresses or configure email delivery. At registration, save the recovery key shown by the app. This key is required to reset a forgotten password. Recovery rotates the key and ends existing sessions.

The Helpdesk runs on the separate Portfolio Supabase project. Auth handles the credentials. Postgres owns workspace memberships, invitations, tickets, and audit events. The Edge Function verifies the staff session and the database checks membership for each team action. The browser never receives administrative credentials.

## Run independently

Serve the web files with `python3 -m http.server 8000 --bind 127.0.0.1 --directory docs`. For your own local backend, start Supabase CLI in this repository, apply its migrations, and serve `helpdesk-teams` and `helpdesk-queue`. Set `HELPDESK_ALLOWED_ORIGINS=http://127.0.0.1:8000` in your local function environment, then point the `team-api` and `guest-api` meta tags in `docs/index.html` to your local functions. The default local function base URL is `http://127.0.0.1:54321/functions/v1/`.

For a hosted deployment, deploy those services in a separate Supabase project and publish `docs/`. Configure the published frontend origin before changing the API URLs. See [backend configuration](supabase/README.md).

The original Spring Boot and React sources remain in `backend/` and `frontend/` for reference.
