const $ = selector => document.querySelector(selector);
const teamApi = $('meta[name="team-api"]').content;
const guestApi = $('meta[name="guest-api"]').content;
const staffKey = "staff-helpdesk-session-v2";
const guestKey = "portfolio-helpdesk-guest-v1";
const authForm = $("#account");
const editForm = $("#ticket-edit");
const createForm = $("#ticket-form");
const commentForm = $("#comment");
const defaultStatus = ["Open", "In progress", "Waiting", "Resolved"];
const defaultPriority = ["Low", "Normal", "High", "Urgent"];
const date = new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"});
const requests = new WeakSet();
let mode = "", account, teams = [], team, members = [], selected = null;
let storedSession, renewal, credentialsMode = "login", guestToken, guestVersion, guestTickets = [];
let stage = 0, listJob = 0, detailJob = 0, offset = 0, searchDelay, createId, noteId;
const randomKey = () => Array.from(crypto.getRandomValues(new Uint8Array(32)),
  byte => byte.toString(16).padStart(2,"0")).join("");

function status(element, text, failed = false) {
  element.textContent = text;
  element.dataset.error = String(failed);
}
function fieldOptions(element, descriptors, empty) {
  const options = descriptors.map(item => typeof item === "string" ? new Option(item) : new Option(item.label,item.value));
  if (empty !== undefined) options.unshift(new Option(empty,""));
  element.replaceChildren(...options);
}
function session(next) {
  storedSession = next;
  try {
    if (next) sessionStorage.setItem(staffKey,JSON.stringify(next));
    else sessionStorage.removeItem(staffKey);
  } catch {}
}
try { storedSession = JSON.parse(sessionStorage.getItem(staffKey)); } catch {}

class RequestError extends Error {
  constructor(text, status, data) {
    super(text);
    this.status = status;
    this.data = data;
  }
}
async function post(url, payload, headers = {}) {
  const response = await fetch(url,{method:"POST",headers:{"Content-Type":"application/json",...headers},
    body:JSON.stringify(payload),cache:"no-store",signal:AbortSignal.timeout(18000)});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new RequestError(data.message ?? "The Helpdesk couldn’t complete that request.",response.status,data);
  return data;
}
function textError(error) {
  return error instanceof RequestError ? error.message : "Couldn’t reach the Helpdesk. Try again.";
}
async function refreshSession() {
  if (!storedSession?.refresh) throw new RequestError("Sign in again.",401,{});
  const old = storedSession;
  renewal ??= post(teamApi,{action:"refresh",refresh:old.refresh}).then(data => {
    if (storedSession === old) session(data.session);
  }).finally(() => { renewal = null; });
  await renewal;
  if (!storedSession?.access) throw new RequestError("Sign in again.",401,{});
}
async function teamRequest(action, fields = {}, workspace = team?.id) {
  const send = () => post(teamApi,{action,team:workspace,...fields},{Authorization:`Bearer ${storedSession.access}`});
  try {
    if (!storedSession?.access || storedSession.expiresAt < Date.now()+30000) await refreshSession();
    try { return await send(); } catch (error) {
      if (error.status !== 401) throw error;
      await refreshSession();
      return await send();
    }
  } catch (error) {
    if (error.status === 401) {
      session(null);
      home("Your staff session ended. Sign in again.");
    }
    throw error;
  }
}
async function guestRequest(action, fields = {}) {
  const key = () => {
    try {
      const existed = localStorage.getItem(guestKey);
      if (existed && /^[0-9a-f]{64}$/.test(existed)) return existed;
      const created = randomKey();
      localStorage.setItem(guestKey,created);
      return created;
    } catch { return randomKey(); }
  };
  guestToken ??= navigator.locks ? await navigator.locks.request(guestKey,key) : key();
  const data = await post(guestApi,{action,version:guestVersion,...fields},{"X-Helpdesk-Token":guestToken});
  guestVersion = data.version;
  guestTickets = data.tickets;
  return data;
}

function home(message = "") {
  stage += 1;
  mode = "";
  account = null;
  team = null;
  selected = null;
  $("#welcome").hidden = false;
  $("#board").hidden = true;
  $("#account-action").textContent = storedSession?.access ? "Resume staff workspace" : "Staff sign-in";
  if ($("#manage-dialog").open) $("#manage-dialog").close();
  if ($("#ticket-dialog").open) $("#ticket-dialog").close();
  status($("#welcome-status"),message);
}
function valueList(form) { return Object.fromEntries(new FormData(form)); }
function handled(form, callback) {
  form.addEventListener("submit",async event => {
    event.preventDefault();
    if (requests.has(form)) return;
    const control = event.submitter;
    requests.add(form);
    if (control) control.disabled = true;
    try { await callback(valueList(form)); } finally {
      requests.delete(form);
      if (control) control.disabled = false;
    }
  });
}

const accountTitles = {login:"Staff sign-in",owner:"Create a workspace",staff:"Join with an invitation",
  recover:"Recover account",join:"Join another workspace"};
const hints = {
  login:"Sign in using your staff username.",
  owner:"Choose a username and a password of at least 12 characters. You’ll receive a recovery key after setup.",
  staff:"Enter your invitation and choose a username and a password of at least 12 characters.",
  recover:"Enter the recovery key you saved and choose a new password.",
  join:"Enter the one-time invitation from the workspace owner.",
};
function setAccountMode(next, invitation = "") {
  credentialsMode = next;
  const groups = {username:next!=="join",name:["owner","staff"].includes(next),teamName:next==="owner",
    invitation:["staff","join"].includes(next),recovery:next==="recover",password:next!=="join"};
  authForm.reset();
  for (const [name, show] of Object.entries(groups)) {
    const input = authForm.elements[name];
    input.closest("label").hidden = !show;
    input.disabled = !show;
    input.required = show;
  }
  authForm.elements.password.autocomplete = next === "login" ? "current-password" : "new-password";
  authForm.elements.password.minLength = next === "login" ? 1 : 12;
  if (invitation) authForm.elements.invitation.value = invitation;
  $("#account-title").textContent = accountTitles[next];
  $("#account-submit").textContent = next === "recover" ? "Reset password" : accountTitles[next];
  $("#account-hint").textContent = hints[next];
  $("#account-links").hidden = next === "join";
  status($("#account-status"),"");
  if (!$("#account-dialog").open) $("#account-dialog").showModal();
}
document.addEventListener("click",event => {
  const accountButton = event.target.closest("[data-account]");
  if (accountButton) {
    const requested = accountButton.dataset.account;
    setAccountMode(requested === "staff" && storedSession?.access ? "join" : requested);
  }
  const closer = event.target.closest("[data-close]");
  if (closer) closer.closest("dialog").close();
});

function recoveryDialog(key, message) {
  $("#recovery-value").value = key;
  $("#recovery-result").textContent = message;
  status($("#recovery-status"),"");
  $("#recovery-dialog").showModal();
}
async function copy(input, message) {
  try { await navigator.clipboard.writeText($(input).value); status($(message),"Copied."); }
  catch { $(input).select(); status($(message),"Copy the selected text."); }
}
$("#copy-recovery").addEventListener("click",()=>copy("#recovery-value","#recovery-status"));
$("#copy-invite").addEventListener("click",()=>copy("#invite-link","#manage-status"));
$("#recovery-dialog").addEventListener("close",()=>{ $("#recovery-value").value = ""; });

handled(authForm,async data => {
  const kind = credentialsMode;
  const alert = $("#account-status");
  const finish = () => { authForm.reset(); $("#account-dialog").close(); };
  status(alert,"Working…");
  let recovery;
  try {
    if (kind === "login") {
      const result = await post(teamApi,{action:"login",...data});
      session(result.session);
      finish();
      await enterTeam();
    } else if (kind === "join") {
      const result = await teamRequest("join",data);
      finish();
      history.replaceState(null,"",location.pathname);
      await enterTeam(result.team);
    } else if (kind === "recover") {
      recovery = randomKey();
      await post(teamApi,{action:"recover",...data,replacement:recovery});
      session(null);
      finish();
      home("Password changed. Sign in with your new password.");
      recoveryDialog(recovery,"Your previous key was replaced and existing staff sessions were ended. Keep this new key private.");
    } else {
      recovery = randomKey();
      const result = await post(teamApi,{action:"register",...data,mode:kind,recovery});
      finish();
      history.replaceState(null,"",location.pathname);
      recoveryDialog(recovery,"This key resets your password. Keep it somewhere only you can access.");
      if (result.session) { session(result.session); await enterTeam(); }
      else home("Your account is ready. Use Staff sign-in to continue.");
    }
  } catch (error) {
    if (kind === "recover" && error.data?.recoveryRotated) {
      finish();
      recoveryDialog(recovery,error.message);
      return;
    }
    status($("#account-dialog").open ? alert : $("#welcome-status"),textError(error),true);
  }
});

function boardOpen(next) {
  mode = next;
  offset = 0;
  selected = null;
  listJob += 1;
  detailJob += 1;
  const guest = mode === "guest";
  const priorities = guest ? ["Low","Medium","High"] : defaultPriority;
  const statuses = guest ? ["Open","In progress","Resolved"] : defaultStatus;
  $("#board").hidden = false;
  $("#welcome").hidden = true;
  $("#board-title").textContent = guest ? "Guest support queue" : team.name;
  $("#board-description").textContent = guest ? "A private sample queue saved to this browser’s guest workspace."
    : `Signed in as ${account.name}. Your team can see the tickets in this workspace.`;
  $("#account-action").textContent = guest ? "Exit guest queue" : "Sign out";
  $("#workspace-control").hidden = guest || teams.length < 2;
  $("#manage").hidden = guest || team?.role !== "owner";
  $("#reset-guest").hidden = !guest;
  $("#join-more").hidden = guest;
  $("#mine-control").hidden = guest;
  $("#mine").checked = false;
  $("#edit-priority").hidden = guest;
  $("#requester-input").hidden = guest;
  createForm.elements.requester.disabled = guest;
  createForm.elements.subject.maxLength = guest ? 90 : 120;
  createForm.elements.description.maxLength = guest ? 500 : 2000;
  createForm.reset();
  fieldOptions($("#filter-status"),statuses,"All statuses");
  fieldOptions($("#filter-priority"),priorities,"All priorities");
  fieldOptions(editForm.elements.status,statuses);
  fieldOptions(editForm.elements.priority,priorities);
  fieldOptions(createForm.elements.priority,priorities);
  createForm.elements.priority.value = guest ? "Medium" : "Normal";
  $("#query").value = "";
  clearTicket();
}
async function enterGuest() {
  const transition = ++stage;
  status($("#welcome-status"),"Opening your guest queue…");
  try {
    await guestRequest("load");
    if (transition !== stage) return;
    boardOpen("guest");
    refreshGuestImport();
    await getList();
  } catch (error) { if (transition === stage) status($("#welcome-status"),textError(error),true); }
}
async function enterTeam(target) {
  const transition = ++stage;
  status($("#welcome-status"),"Opening your staff workspace…");
  try {
    const data = await teamRequest("account");
    if (transition !== stage) return;
    account = data.account;
    teams = data.teams;
    const chosen = teams.find(item => item.id === target) ?? teams[0];
    if (!chosen) { home("This account has no team yet. Ask a workspace owner for a new invitation."); return; }
    const dataMembers = await teamRequest("members",{},chosen.id);
    if (transition !== stage) return;
    team = chosen;
    members = dataMembers.members;
    fieldOptions($("#teams"),teams.map(item => ({value:item.id,label:item.name})));
    $("#teams").value = team.id;
    boardOpen("team");
    $("#import-guest").hidden = true;
    await getList();
  } catch (error) { if (transition === stage) status($("#welcome-status"),textError(error),true); }
}
$("#teams").addEventListener("change",()=>enterTeam($("#teams").value));
$("#guest").addEventListener("click",enterGuest);
$("#account-action").addEventListener("click",async () => {
  if (mode === "guest") { home(); return; }
  if (mode === "team") {
    const token = storedSession?.access;
    session(null);
    home("Signed out.");
    if (token) await post(teamApi,{action:"logout"},{Authorization:`Bearer ${token}`}).catch(() => {});
  } else if (storedSession?.access) await enterTeam();
  else setAccountMode("login");
});
$("#join-more").addEventListener("click",()=>setAccountMode("join"));

function clearTicket() {
  selected = null;
  $("#ticket-number").textContent = "";
  $("#detail-title").textContent = "Ticket details";
  $("#requester").textContent = "";
  $("#description").textContent = "Select a ticket to view its details.";
  for (const selector of ["#ticket-edit","#activity-panel","#comment"]) $(selector).hidden = true;
  status($("#detail-status"),"");
  commentForm.reset();
  noteId = crypto.randomUUID();
}
function timeLabel(value) { return value ? date.format(new Date(value)) : ""; }
function showTicket(ticket, records) {
  if (selected?.id !== ticket.id) {
    commentForm.reset();
    noteId = crypto.randomUUID();
  }
  selected = ticket;
  $("#ticket-number").textContent = `HD-${ticket.number ?? ticket.id}`;
  $("#detail-title").textContent = ticket.subject;
  $("#requester").textContent = ticket.requester ? `Requester: ${ticket.requester}` : "";
  $("#description").textContent = ticket.description;
  editForm.hidden = false;
  $("#activity-panel").hidden = false;
  commentForm.hidden = mode === "guest";
  const choices = mode === "guest"
    ? ["Unassigned","Maya Chen","Jordan Lee","Sam Patel"]
    : members.map(member => ({value:member.id,label:`${member.name} (@${member.username})`}));
  fieldOptions(editForm.elements.assignee,choices,mode === "team" ? "Unassigned" : undefined);
  editForm.elements.assignee.value = ticket.assignee ?? "";
  editForm.elements.status.value = ticket.status;
  editForm.elements.priority.value = ticket.priority;
  $("#history").replaceChildren(...records.map(event => {
    const item = document.createElement("li");
    const meta = document.createElement("span");
    meta.textContent = event.author ? `${event.author} · ${timeLabel(event.created_at)}` : "";
    item.append(meta,document.createTextNode(event.message));
    return item;
  }));
}
async function getTicket(id, focus = false) {
  const activeStage = stage;
  const requestId = ++detailJob;
  status($("#detail-status"),"Loading details…");
  try {
    if (mode === "guest") {
      const ticket = guestTickets.find(item=>item.id===id);
      if (!ticket) return;
      showTicket(ticket,[...ticket.activity].reverse().map(message=>({message})));
    } else {
      const data = await teamRequest("detail",{id});
      if (requestId !== detailJob || activeStage !== stage) return;
      showTicket(data.ticket,data.history);
    }
    for (const button of $("#tickets").querySelectorAll("button")) button.setAttribute("aria-pressed",String(button.dataset.id===String(id)));
    status($("#detail-status"),"");
    if (focus && matchMedia("(max-width:760px)").matches) $("#detail-title").focus();
  } catch (error) {
    if (requestId === detailJob && activeStage === stage) status($("#detail-status"),textError(error),true);
  }
}
function drawTickets(tickets,total) {
  const list = $("#tickets");
  const guest = mode === "guest";
  list.replaceChildren(...tickets.map(ticket=>{
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = ticket.subject;
    button.dataset.id = ticket.id;
    button.setAttribute("aria-pressed",String(ticket.id===selected?.id));
    button.addEventListener("click",()=>getTicket(ticket.id,true));
    const meta = document.createElement("p");
    meta.className = "ticket-meta";
    const badge = document.createElement("span");
    badge.className = "badge" + (ticket.priority==="Urgent" ? " urgent" : "");
    badge.textContent = ticket.status;
    const assignee = guest ? ticket.assignee : members.find(member=>member.id===ticket.assignee)?.name ?? "Unassigned";
    meta.append(`HD-${ticket.number ?? ticket.id}`,badge,`${ticket.priority} · ${assignee}`);
    item.append(button,meta);
    return item;
  }));
  if (!tickets.length) {
    const item = document.createElement("li");
    item.textContent = "No tickets match these filters.";
    list.append(item);
  }
  $("#page-count").textContent = total ? `${offset+1}–${offset+tickets.length} of ${total}` : "0 tickets";
  $("#previous").disabled = offset===0;
  $("#next").disabled = offset+tickets.length>=total;
}
async function getList(reloadGuest = false) {
  const current = ++listJob;
  const activeStage = stage;
  const filter = { query:$("#query").value, status:$("#filter-status").value, priority:$("#filter-priority").value,
    mine:$("#mine").checked, offset };
  status($("#list-status"),"Refreshing queue…");
  try {
    let data;
    if (mode === "guest") {
      if (reloadGuest) await guestRequest("load");
      const term = filter.query.trim().toLowerCase();
      const matches = guestTickets.filter(ticket =>
        (!term || `HD-${ticket.id} ${ticket.subject}`.toLowerCase().includes(term))
        && (!filter.status || ticket.status===filter.status) && (!filter.priority || ticket.priority===filter.priority));
      data = {tickets:matches.slice(offset,offset+20),total:matches.length};
    } else data = await teamRequest("list",filter);
    if (current !== listJob || activeStage !== stage) return;
    if (offset && offset >= data.total) { offset = 0; await getList(); return; }
    drawTickets(data.tickets,data.total);
    status($("#list-status"),"");
  } catch (error) {
    if (current===listJob && activeStage===stage) status($("#list-status"),textError(error),true);
  }
}
function changeFilters() { offset=0; void getList(); }
$("#query").addEventListener("input",()=>{
  clearTimeout(searchDelay);
  searchDelay=setTimeout(changeFilters,190);
});
for (const selector of ["#filter-status","#filter-priority","#mine"]) $(selector).addEventListener("change",changeFilters);
$("#previous").addEventListener("click",()=>{offset=Math.max(0,offset-20);void getList();});
$("#next").addEventListener("click",()=>{offset+=20;void getList();});
$("#refresh").addEventListener("click",async ()=>{
  if (mode==="team") {
    try { members=(await teamRequest("members")).members; }
    catch (error) { status($("#list-status"),textError(error),true); return; }
  }
  await getList(true);
  if (selected) await getTicket(selected.id);
});

$("#new-ticket").addEventListener("click",()=>{
  createForm.reset();
  createForm.elements.priority.value=mode==="guest" ? "Medium" : "Normal";
  createId=crypto.randomUUID();
  status($("#create-status"),"");
  $("#ticket-dialog").showModal();
});
handled(createForm,async details=>{
  const alert=$("#create-status");
  const originalStage=stage;
  status(alert,"Creating ticket…");
  try {
    const data = mode==="guest" ? await guestRequest("create",{ticket:details})
      : await teamRequest("create",{id:createId,...details});
    if (stage!==originalStage) return;
    $("#ticket-dialog").close();
    $("#query").value="";
    $("#filter-status").value="";
    $("#filter-priority").value="";
    $("#mine").checked=false;
    offset=0;
    await getList();
    await getTicket(data.id ?? data.changedId,true);
    status($("#detail-status"),"Ticket created.");
  } catch (error) {
    if (mode==="guest" && error.data?.outcome==="conflict") await getList(true);
    status(alert,textError(error),true);
  }
});
handled(editForm,async changes=>{
  if (!selected) return;
  const original=selected.id;
  const originalJob=detailJob;
  const alert=$("#detail-status");
  status(alert,"Saving changes…");
  try {
    if (mode==="guest") {
      await guestRequest("update",{id:original,assignee:changes.assignee,status:changes.status});
      if (originalJob===detailJob) await getTicket(original);
    } else {
      const result=await teamRequest("update",{id:original,version:selected.version,...changes});
      if (originalJob===detailJob) showTicket(result.ticket,result.history);
    }
    await getList();
    if (selected?.id===original) status(alert,"Changes saved.");
  } catch (error) {
    if (mode==="guest" && error.data?.outcome==="conflict") await getList(true);
    if (selected?.id===original) status(alert,textError(error),true);
  }
});
handled(commentForm,async ({comment})=>{
  if (!selected) return;
  const original=selected.id;
  const originalJob=detailJob;
  const alert=$("#detail-status");
  status(alert,"Adding note…");
  try {
    const result=await teamRequest("comment",{id:original,requestId:noteId,comment});
    if (originalJob===detailJob) {
      showTicket(result.ticket,result.history);
      commentForm.reset();
      noteId=crypto.randomUUID();
      status(alert,"Note added.");
    }
    await getList();
  } catch (error) { if (selected?.id===original) status(alert,textError(error),true); }
});

function oldTickets() {
  try { const parsed=JSON.parse(localStorage.getItem("portfolio-helpdesk-v1")); return Array.isArray(parsed)?parsed:[]; }
  catch { return []; }
}
function refreshGuestImport() { $("#import-guest").hidden = guestVersion!==0 || !oldTickets().length; }
$("#reset-guest").addEventListener("click",async ()=>{
  if (!confirm("Reset your private guest queue to the sample tickets?")) return;
  try {
    await guestRequest("reset");
    clearTicket();
    offset=0;
    await getList();
    refreshGuestImport();
    status($("#list-status"),"Sample queue restored.");
  } catch (error) { status($("#list-status"),textError(error),true); }
});
$("#import-guest").addEventListener("click",async ()=>{
  if (!confirm("Send the tickets saved by the earlier browser demo to this guest workspace?")) return;
  try {
    await guestRequest("import",{tickets:oldTickets()});
    refreshGuestImport();
    await getList();
    status($("#list-status"),"Tickets imported from this browser.");
  } catch (error) { status($("#list-status"),textError(error),true); }
});

function accessButton(label, action) {
  const button=document.createElement("button");
  button.type="button";
  button.textContent=label;
  button.addEventListener("click",action);
  return button;
}
async function manageAction(action,id,message) {
  const alert=$("#manage-status");
  try {
    await teamRequest(action,{id});
    if (action==="remove") members=(await teamRequest("members")).members;
    await loadManage();
    await getList();
    status(alert,message);
  } catch (error) { status(alert,textError(error),true); }
}
async function loadManage() {
  const data=await teamRequest("invites");
  $("#members").replaceChildren(...members.map(member=>{
    const row=document.createElement("li");
    const name=document.createElement("span");
    name.textContent=`${member.name} (@${member.username}) · ${member.role}`;
    row.append(name);
    if (member.role!=="owner") row.append(accessButton("Remove",()=>{
      if (confirm(`Remove ${member.name} and unassign their tickets?`)) void manageAction("remove",member.id,"Staff access removed.");
    }));
    return row;
  }));
  $("#invites").replaceChildren(...data.invites.map(invite=>{
    const row=document.createElement("li");
    const name=document.createElement("span");
    name.textContent=`${invite.label} · ${invite.consumed_at ? "Used" : new Date(invite.expires_at)<=new Date() ? "Expired" : `Expires ${timeLabel(invite.expires_at)}`}`;
    row.append(name);
    if (!invite.consumed_at && new Date(invite.expires_at)>new Date()) row.append(accessButton("Revoke",()=>manageAction("revoke",invite.id,"Invitation revoked.")));
    return row;
  }));
}
$("#manage").addEventListener("click",async ()=>{
  $("#invite-result").hidden=true;
  status($("#manage-status"),"");
  $("#manage-dialog").showModal();
  try { await loadManage(); }
  catch (error) { status($("#manage-status"),textError(error),true); }
});
$("#manage-dialog").addEventListener("close",()=>{ $("#invite-link").value=""; });
handled($("#invite-form"),async ({label})=>{
  const alert=$("#manage-status");
  try {
    const data=await teamRequest("invite",{label});
    const link=new URL(location.pathname,location.origin);
    link.hash=new URLSearchParams({invite:data.invite});
    $("#invite-link").value=link.href;
    $("#invite-result").hidden=false;
    $("#invite-form").reset();
    await loadManage();
    status(alert,"Invitation created.");
  } catch (error) { status(alert,textError(error),true); }
});

const invitation=new URLSearchParams(location.hash.slice(1)).get("invite");
if (invitation && /^[0-9a-f]{64}$/.test(invitation)) {
  if (storedSession) {
    await enterTeam();
    setAccountMode(storedSession?.access ? "join" : "staff",invitation);
  } else setAccountMode("staff",invitation);
} else if (location.hash==="#guest") await enterGuest();
else if (storedSession) await enterTeam();
