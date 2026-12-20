const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const priorities = new Set(["Low", "Medium", "High"]);
const statuses = new Set(["Open", "In progress", "Resolved"]);
const assignees = new Set(["Unassigned", "Maya Chen", "Jordan Lee", "Sam Patel"]);
const actions = new Set(["load", "create", "update", "reset", "import"]);
const errors = {
  conflict: [409, "The queue changed in another request. Review the latest queue before trying again."],
  expired: [410, "This queue expired. Open a new sample queue to continue."],
  missing: [404, "That ticket is no longer in this queue."],
  rate_limit: [429, "The demo has reached a temporary limit. Please try again later."],
  queue_full: [409, "This demo queue has reached its 100-ticket limit."],
  invalid: [400, "The request could not be applied to this queue."],
};

function validText(value, max) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max && !value.includes("\0");
}

function inputTicket(ticket) {
  if (!isRecord(ticket) || !validText(ticket.subject, 90)
    || !validText(ticket.description, 500) || !priorities.has(ticket.priority)) return null;
  return { subject: ticket.subject.trim(), description: ticket.description.trim(), priority: ticket.priority };
}

function validTicketId(id) {
  return Number.isInteger(id) && id >= 1045 && id <= 2_147_483_647;
}

function importTickets(tickets) {
  if (!Array.isArray(tickets) || !tickets.length || tickets.length > 100) return null;
  const ids = new Set();
  const clean = [];
  for (const ticket of tickets) {
    const basic = inputTicket(ticket);
    if (!basic || !validTicketId(ticket.id) || ticket.id >= 2_000_000_000 || ids.has(ticket.id)
      || !statuses.has(ticket.status) || !assignees.has(ticket.assignee)
      || !Array.isArray(ticket.activity) || ticket.activity.some(line => !validText(line, 160))) return null;
    ids.add(ticket.id);
    clean.push({
      ...basic, id: ticket.id, status: ticket.status, assignee: ticket.assignee,
      activity: [...ticket.activity.slice(-39), "Imported from this browser."],
    });
  }
  return clean;
}

function validate(body) {
  if (!isRecord(body) || !actions.has(body.action)) return null;
  const { action, version } = body;
  if (action !== "load" && (!Number.isInteger(version) || version < 0 || version > 2_147_483_647)) return null;
  let payload = {};
  switch (action) {
    case "create":
      payload = inputTicket(body.ticket);
      if (!payload) return null;
      break;
    case "update":
      if (!validTicketId(body.id) || !statuses.has(body.status) || !assignees.has(body.assignee)) return null;
      payload = { id: body.id, status: body.status, assignee: body.assignee };
      break;
    case "import": {
      const tickets = importTickets(body.tickets);
      if (!tickets) return null;
      payload = { tickets };
      break;
    }
  }
  return { p_action: action, p_version: action === "load" ? null : version, p_payload: payload };
}

async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const maxBytes = 512 * 1024;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}

export function createHelpdeskHandler({ projectUrl, serviceKey, allowedOrigins, fetchApi = fetch }) {
  return async request => {
    const origin = request.headers.get("origin");
    const headers = new Headers({
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Helpdesk-Token",
      "Cache-Control": "no-store",
      "Vary": "Origin",
    });
    const reply = (data, status = 200) => Response.json(data, { status, headers });
    if (origin && !allowedOrigins.has(origin)) return reply({ message: "Origin not allowed." }, 403);
    if (origin) headers.set("Access-Control-Allow-Origin", origin);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (request.method !== "POST") return reply({ message: "Use POST for queue requests." }, 405);

    const token = request.headers.get("x-helpdesk-token");
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return reply({ message: "A guest queue key is required." }, 401);

    let command;
    try {
      command = validate(await readBody(request));
    } catch {
      return reply({ message: "Send a valid JSON request." }, 400);
    }
    if (!command) return reply({ message: "Check the ticket fields or request size and try again." }, 400);

    if (!projectUrl || !serviceKey) return reply({ message: "The helpdesk is temporarily unavailable." }, 503);
    try {
      // The browser holds the guest key. PostgreSQL receives only its digest.
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      const workspace = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      const dbHeaders = { apikey: serviceKey, "Content-Type": "application/json" };
      if (!serviceKey.startsWith("sb_secret_")) dbHeaders.Authorization = `Bearer ${serviceKey}`;
      const response = await fetchApi(new URL("/rest/v1/rpc/helpdesk_demo_queue", projectUrl), {
        method: "POST",
        headers: dbHeaders,
        body: JSON.stringify({ p_workspace: workspace, ...command }),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        console.error("Helpdesk database request failed", response.status);
        return reply({ message: "The helpdesk is temporarily unavailable." }, 503);
      }
      const result = await response.json();
      const failure = errors[result.outcome];
      if (failure) return reply({ ...result, message: failure[1] }, failure[0]);
      return reply(result);
    } catch (error) {
      console.error("Helpdesk database connection failed", error.name);
      return reply({ message: "The helpdesk is temporarily unavailable." }, 503);
    }
  };
}
