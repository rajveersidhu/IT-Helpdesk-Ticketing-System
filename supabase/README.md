# Helpdesk demo backend

The GitHub Pages demo calls the `helpdesk-queue` Edge Function in the separate Portfolio project. The endpoint URL is configured in the `helpdesk-api` meta tag in `demos/helpdesk.html`. The frontend uses no Supabase admin credentials.

Every browser generates a guest key with Web Crypto and stores it locally. The server hashes the key and looks up exactly one workspace. PostgreSQL persists the tickets and activity. The database tables are in a private schema, and only the Edge Function’s service role can call the RPC. A workspace revision prevents stale requests from overwriting the queue. The API caps each queue at 100 tickets and limits new queues and writes. Queues expire 30 days after the last saved change. Expired rows are cleaned up when a new queue is created.

For local development, start the Supabase stack, apply the migration, and serve the function. Set `HELPDESK_ALLOWED_ORIGINS` in the function’s local environment to the origin serving the static site. In a local copy of the demo HTML, set the endpoint to `http://127.0.0.1:54321/functions/v1/helpdesk-queue` if using the default local API port.
