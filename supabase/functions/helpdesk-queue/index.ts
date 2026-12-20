import { createHelpdeskHandler } from "./handler.mjs";

const configuredOrigins = Deno.env.get("HELPDESK_ALLOWED_ORIGINS") ?? "https://rajveersidhu.github.io";
const availableKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
Deno.serve(createHelpdeskHandler({
  projectUrl: Deno.env.get("SUPABASE_URL"),
  serviceKey: availableKeys.default ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
  allowedOrigins: new Set(configuredOrigins.split(",").map(origin => origin.trim()).filter(Boolean)),
}));
