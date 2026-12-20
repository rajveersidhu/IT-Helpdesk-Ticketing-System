import { teamHandler } from "./handler.mjs";

const keyFrom = (dictionary: string, legacy: string) =>
  JSON.parse(Deno.env.get(dictionary) ?? "{}").default ?? Deno.env.get(legacy);

Deno.serve(teamHandler({
  projectUrl: Deno.env.get("SUPABASE_URL"),
  service: keyFrom("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY"),
  publishable: keyFrom("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY"),
  originList: new Set((Deno.env.get("HELPDESK_ALLOWED_ORIGINS") ?? "https://rajveersidhu.github.io").split(",").map((origin: string) => origin.trim())),
}));
