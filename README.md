# IT Helpdesk Ticketing System

[Open the standalone Helpdesk](https://rajveersidhu.github.io/IT-Helpdesk-Ticketing-System/).

Create a support ticket, assign a technician, move the request to Resolved, and review its activity history. The app saves its data to PostgreSQL through a Supabase Edge Function. Visitors get an isolated guest queue without creating an account. The browser retains a guest key, and the queue stays accessible for 30 days after its last saved change. Use fictional details in the public demo.

## Run independently

The web app lives in `docs/` and does not require a build. Serve it with `python3 -m http.server 8000 --bind 127.0.0.1 --directory docs`.

For a self-contained backend, start the Supabase CLI stack from this repository. Apply the migration in `supabase/migrations/`. Serve `helpdesk-queue` with `HELPDESK_ALLOWED_ORIGINS=http://127.0.0.1:8000` in its function environment. Point the `helpdesk-api` meta tag in your local copy of `docs/index.html` to the function URL. The default local URL is `http://127.0.0.1:54321/functions/v1/helpdesk-queue`. See [backend notes](supabase/README.md) for the storage and access model.

For a hosted deployment, apply the migration and deploy the Edge Function to the chosen Supabase project. Set the allowed site origin in `HELPDESK_ALLOWED_ORIGINS`, update the frontend endpoint, and publish the `docs/` folder. The public website contains no Supabase admin credentials.

The original Spring Boot and React implementation is preserved in `backend/` and `frontend/`. The published guest application uses `docs/` and `supabase/`.
