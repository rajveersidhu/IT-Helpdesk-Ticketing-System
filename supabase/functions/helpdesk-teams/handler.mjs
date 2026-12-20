const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const key = /^[0-9a-f]{64}$/;
const username = /^[a-z0-9][a-z0-9_-]{2,31}$/;
const ticketStatus = new Set(["Open", "In progress", "Waiting", "Resolved"]);
const priority = new Set(["Low", "Normal", "High", "Urgent"]);
const actions = new Set(["account", "join", "members", "list", "create", "detail", "update", "comment", "invites", "invite", "revoke", "remove"]);
const errorMessages = {
  session: [401, "Your session ended. Sign in again."],
  forbidden: [403, "You don’t have access to this workspace or action."],
  missing: [404, "This item is no longer available."],
  conflict: [409, "This ticket changed. Reload its details before saving again."],
  assignee: [400, "Select someone who belongs to this workspace."],
  limit: [409, "This workspace reached its limit for this action."],
  invalid: [400, "Check the form and try again."],
};

function text(value, maximum, optional = false) {
  return typeof value === "string" && value.length <= maximum && !value.includes("\0")
    && (optional || value.trim().length > 0);
}

function validPassword(value) {
  return typeof value === "string" && value.length >= 12 && new TextEncoder().encode(value).length <= 72
    && !value.includes("\0");
}

function alias(user) {
  return `${user}@workspace.helpdesk.invalid`;
}

async function digest(token) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))),
    byte => byte.toString(16).padStart(2, "0")).join("");
}

function createKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function readJson(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let body = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > 24 * 1024) {
      await reader.cancel();
      return null;
    }
    body += decoder.decode(value, {stream:true});
  }
  const data = JSON.parse(body + decoder.decode());
  return data && typeof data === "object" && !Array.isArray(data) ? data : null;
}

function payload(action, data) {
  switch (action) {
    case "list":
      if (!text(data.query, 120, true) || !Number.isInteger(data.offset) || data.offset < 0
        || data.offset > 5000 || (data.status && !ticketStatus.has(data.status))
        || (data.priority && !priority.has(data.priority))) return null;
      return { query:data.query.trim(), status:data.status ?? "", priority:data.priority ?? "", mine:data.mine === true, offset:data.offset };
    case "create":
      if (!guid.test(data.id) || !text(data.subject,120) || !text(data.description,2000) || !text(data.requester,100,true) || !priority.has(data.priority)) return null;
      return {id:data.id,subject:data.subject.trim(),description:data.description.trim(),requester:data.requester.trim(),priority:data.priority};
    case "detail":
    case "revoke":
    case "remove":
      return guid.test(data.id) ? {id:data.id} : null;
    case "update":
      if (!guid.test(data.id) || !Number.isInteger(data.version) || data.version < 0 || data.version > 2_147_483_647
        || !ticketStatus.has(data.status) || !priority.has(data.priority) || (data.assignee !== "" && !guid.test(data.assignee))) return null;
      return {id:data.id,version:data.version,status:data.status,priority:data.priority,assignee:data.assignee};
    case "comment":
      return guid.test(data.id) && guid.test(data.requestId) && text(data.comment,1000)
        ? {id:data.id,requestId:data.requestId,comment:data.comment.trim()} : null;
    case "invite":
      return text(data.label,60) ? {label:data.label.trim()} : null;
    case "join":
      return key.test(data.invitation) ? {invitation:data.invitation} : null;
    default:
      return {};
  }
}

function sessionId(token) {
  const body = token.split(".")[1];
  const claims = JSON.parse(atob(body.replaceAll("-", "+").replaceAll("_", "/")));
  return claims.session_id;
}

export function teamHandler({ projectUrl, service, publishable, originList, fetchApi = fetch }) {
  const jsonHeaders = {"Content-Type":"application/json"};
  async function project(path, { method = "POST", body, token, elevated = false } = {}) {
    const apiKey = elevated ? service : publishable;
    const headers = { ...jsonHeaders, apikey: apiKey };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (elevated && !service.startsWith("sb_secret_")) headers.Authorization = `Bearer ${service}`;
    const response = await fetchApi(new URL(path, projectUrl), {
      method, headers, body:body === undefined ? undefined : JSON.stringify(body), signal:AbortSignal.timeout(9000),
    });
    const data = await response.json().catch(() => null);
    return {ok:response.ok,status:response.status,data};
  }
  const rpc = (name, body) => project(`/rest/v1/rpc/${name}`,{elevated:true,body});
  const authenticate = (email,password) => project("/auth/v1/token?grant_type=password",{body:{email,password}});
  const recovery = (user, oldKey, newKey) => rpc("helpdesk_team_recovery",{
    p_username:user,p_old:oldKey,p_new:newKey,
  });
  function session(data) {
    return {access:data.access_token,refresh:data.refresh_token,expiresAt:Date.now() + data.expires_in * 1000};
  }

  return async request => {
    const origin = request.headers.get("origin");
    const headers = new Headers({"Cache-Control":"no-store","Vary":"Origin",
      "Access-Control-Allow-Headers":"Content-Type, Authorization", "Access-Control-Allow-Methods":"POST, OPTIONS"});
    const reply = (body,status=200) => Response.json(body,{status,headers});
    if (origin && !originList.has(origin)) return reply({message:"This origin cannot access the Helpdesk."},403);
    if (origin) headers.set("Access-Control-Allow-Origin",origin);
    if (request.method === "OPTIONS") return new Response(null,{status:204,headers});
    if (request.method !== "POST") return reply({message:"Use POST."},405);

    try {
      const data = await readJson(request).catch(() => null);
      if (!data) return reply({message:"Send a valid Helpdesk request."},400);
      const action = data.action;
      const user = typeof data.username === "string" ? data.username.trim().toLowerCase() : "";
      if (action === "login") {
        if (!username.test(user) || !text(data.password,72)) return reply({message:"Enter your username and password."},400);
        const result = await authenticate(alias(user),data.password);
        if (!result.ok) return reply({message:result.status === 429 ? "Too many sign-in attempts. Try again later." : "Username or password is incorrect."},result.status === 429 ? 429 : 401);
        return reply({session:session(result.data)});
      }
      if (action === "refresh") {
        if (!text(data.refresh,512)) return reply({message:"Sign in again."},401);
        const result = await project("/auth/v1/token?grant_type=refresh_token",{body:{refresh_token:data.refresh}});
        return result.ok ? reply({session:session(result.data)}) : reply({message:"Sign in again."},401);
      }
      if (action === "register") {
        if (!username.test(user) || !validPassword(data.password) || !text(data.name,60) || !key.test(data.recovery)
          || !["owner","staff"].includes(data.mode) || (data.mode === "owner" && !text(data.teamName,80))
          || (data.mode === "staff" && !key.test(data.invitation))) {
          return reply({message:"Check your account details, password, and workspace or invitation."},400);
        }
        const enrollment = {username:user,name:data.name.trim(),mode:data.mode,recovery:await digest(data.recovery)};
        if (data.mode === "owner") enrollment.team = data.teamName.trim();
        else enrollment.invitation = await digest(data.invitation);
        const email = alias(user);
        const created = await project("/auth/v1/admin/users",{elevated:true,body:{
          email,password:data.password,email_confirm:true,app_metadata:{helpdesk_enrollment_v2:enrollment},
        }});
        if (!created.ok) {
          if (created.status === 422) return reply({message:"That username is unavailable. Choose another."},409);
          return reply({message:data.mode === "staff" ? "Check that the invitation is valid and unused, then try again." : "The workspace couldn’t be created. Try again later."},400);
        }
        const loggedIn = await authenticate(email,data.password);
        return reply({registered:true,session:loggedIn.ok ? session(loggedIn.data) : null},201);
      }
      if (action === "recover") {
        if (!username.test(user) || !validPassword(data.password) || !key.test(data.recovery)
          || !key.test(data.replacement) || data.recovery === data.replacement) return reply({message:"Check the recovery details."},400);
        const oldKey = await digest(data.recovery);
        const nextKey = await digest(data.replacement);
        const redeemed = await recovery(user,oldKey,nextKey);
        if (!redeemed.ok) return reply({message:"Recovery is temporarily unavailable."},503);
        if (!guid.test(redeemed.data)) return reply({message:"The username and recovery key don’t match."},400);
        let changed;
        try {
          changed = await project(`/auth/v1/admin/users/${redeemed.data}`,{method:"PUT",elevated:true,body:{password:data.password}});
        } catch {
          return reply({recoveryRotated:true,message:"The password change couldn’t be confirmed. Keep the replacement key and try signing in."},503);
        }
        if (!changed.ok) {
          const rollback = await recovery(user,nextKey,oldKey);
          return reply({recoveryRotated:!rollback.ok || !rollback.data,message:"The password couldn’t be changed. Try again."},503);
        }
        return reply({recoveryRotated:true});
      }

      const token = request.headers.get("Authorization")?.match(/^Bearer ([A-Za-z0-9._-]+)$/)?.[1];
      if (!token || token.length > 8000) return reply({message:"Sign in to use a team workspace."},401);
      if (action === "logout") {
        await project("/auth/v1/logout?scope=local",{token});
        return reply({ok:true});
      }
      if (!actions.has(action) || (!["account","join"].includes(action) && !guid.test(data.team))) {
        return reply({message:"Choose a valid workspace and action."},400);
      }
      const details = payload(action,data);
      if (!details) return reply({message:"Check the fields and try again."},400);

      const verified = await project("/auth/v1/user",{method:"GET",token});
      if (!verified.ok || !guid.test(verified.data?.id) || !guid.test(sessionId(token))) {
        return reply({message:"Your session ended. Sign in again."},401);
      }
      let invite;
      if (action === "invite") {
        invite = createKey();
        details.hash = await digest(invite);
      }
      if (action === "join") details.invitation = await digest(details.invitation);
      const result = await rpc("helpdesk_team_command",{p_actor:verified.data.id,p_session:sessionId(token),
        p_action:action,p_team:data.team ?? null,p_payload:details});
      if (!result.ok) return reply({message:action === "join" ? "That invitation is invalid, expired, or already used." : "The workspace couldn’t complete that request."},action === "join" ? 400 : 503);
      const failure = errorMessages[result.data?.error];
      if (failure) return reply({code:result.data.error,message:failure[1]},failure[0]);
      return reply(invite ? {...result.data,invite} : result.data);
    } catch (error) {
      console.error("Helpdesk team request failed",error.name);
      return reply({message:"The Helpdesk is temporarily unavailable. Try again."},503);
    }
  };
}
