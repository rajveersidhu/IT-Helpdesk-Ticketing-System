"use strict";

const guestKey = "portfolio-helpdesk-guest-v1";
const legacyKey = "portfolio-helpdesk-v1";
const api = document.querySelector('meta[name="helpdesk-api"]').content;
const tokenPattern = /^[0-9a-f]{64}$/;
let token;
let sessionOnly = false;

function browserToken() {
  if (token) return token;
  const fresh = () => Array.from(crypto.getRandomValues(new Uint8Array(32)),
    byte => byte.toString(16).padStart(2, "0")).join("");
  try {
    const saved = localStorage.getItem(guestKey);
    if (saved && tokenPattern.test(saved)) return saved;
    const key = fresh();
    localStorage.setItem(guestKey, key);
    return key;
  } catch {
    sessionOnly = true;
    return fresh();
  }
}

function browserTickets() {
  try {
    const saved = JSON.parse(localStorage.getItem(legacyKey));
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

const byId = id => document.getElementById(id);
const ticketList = byId("tickets");
const search = byId("search");
const statusFilter = byId("filter-status");
const priorityFilter = byId("filter-priority");
const statusMessage = byId("queue-status");
const detail = byId("ticket-detail");
const update = byId("update-ticket");
const create = byId("create-ticket");
const reset = byId("reset");
const reload = byId("reload");
const importButton = byId("import-tickets");
const connection = byId("connection-status");
const legacyTickets = browserTickets();
let tickets = [];
let selected;
let revision = null;
let busy = false;

function feedback(element, message, kind = "muted") {
  element.textContent = message;
  element.className = `small ${kind}`;
}

function setBusy(state) {
  busy = state;
  const locked = state || revision === null;
  for (const control of [...create.elements, ...update.elements, reset, importButton]) {
    control.disabled = locked;
  }
  reload.disabled = state;
  byId("import-panel").hidden = revision !== 0 || !legacyTickets.length;
}

function applyQueue(data, selection = selected) {
  revision = data.version;
  tickets = data.tickets;
  selected = tickets.some(ticket => ticket.id === selection) ? selection : tickets[0]?.id;
  renderQueue();
  renderDetail();
}

async function queueRequest(action, { payload = {}, status = connection, progress, onSuccess } = {}) {
  if (busy || (action !== "load" && revision === null)) return;
  setBusy(true);
  feedback(status, progress);
  try {
    if (!token) token = navigator.locks
      ? await navigator.locks.request(guestKey, browserToken)
      : browserToken();
    const response = await fetch(api, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Helpdesk-Token": token },
      body: JSON.stringify({ action, version: revision, ...payload }),
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    });
    const data = await response.json();
    if (!response.ok) {
      if (data.outcome === "conflict") applyQueue(data);
      if (data.outcome === "expired") {
        revision = null;
        feedback(connection, "This queue expired. Select Reload queue to open a new sample queue.", "error");
      }
      feedback(status, data.message || "The request could not be completed. Try again.", "error");
      return;
    }
    if (!Number.isInteger(data.version) || !Array.isArray(data.tickets)) throw new Error("Invalid queue response");
    applyQueue(data, action === "create" ? data.changedId : action === "reset" ? null : selected);
    onSuccess?.(data);
  } catch {
    feedback(status, "Couldn’t reach the helpdesk. Try again to confirm the change.", "error");
  } finally {
    setBusy(false);
  }
}

function loadQueue() {
  queueRequest("load", {
    progress: "Connecting to the helpdesk…",
    onSuccess: () => feedback(connection, sessionOnly
      ? "Connected. Browser storage is unavailable, so this queue will be accessible only until you leave this page."
      : "Connected. Ticket changes are saved to the server."),
  });
}

function renderQueue() {
  const countIds = { Open: "count-open", "In progress": "count-progress", Resolved: "count-resolved" };
  for (const [status, id] of Object.entries(countIds)) {
    byId(id).textContent = tickets.filter(ticket => ticket.status === status).length;
  }

  const query = search.value.trim().toLowerCase();
  const shown = tickets.filter(ticket =>
    `hd-${ticket.id} ${ticket.subject} ${ticket.description}`.toLowerCase().includes(query)
    && (!statusFilter.value || ticket.status === statusFilter.value)
    && (!priorityFilter.value || ticket.priority === priorityFilter.value)
  );
  statusMessage.textContent = `${shown.length} of ${tickets.length} tickets shown.`;
  if (!shown.length) {
    const empty = document.createElement("li");
    empty.textContent = "No tickets match these filters.";
    ticketList.replaceChildren(empty);
    return;
  }
  ticketList.replaceChildren(...shown.map(ticket => {
    const item = document.createElement("li");
    const header = document.createElement("div");
    const button = document.createElement("button");
    const priority = document.createElement("span");
    const metadata = document.createElement("p");
    header.className = "record-header";
    button.type = "button";
    button.textContent = ticket.subject;
    button.setAttribute("aria-pressed", String(ticket.id === selected));
    button.setAttribute("aria-controls", "ticket-detail");
    button.addEventListener("click", () => {
      if (busy) return;
      feedback(byId("update-status"), "");
      selected = ticket.id;
      ticketList.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-pressed", "true");
      renderDetail();
      if (matchMedia("(max-width: 730px)").matches) byId("detail-title").focus();
    });
    priority.className = `badge ${ticket.priority.toLowerCase()}`;
    priority.textContent = ticket.priority;
    metadata.className = "meta";
    metadata.textContent = `HD-${ticket.id} · ${ticket.status} · ${ticket.assignee}`;
    header.append(button, priority);
    item.append(header, metadata);
    return item;
  }));
}

function renderDetail() {
  const ticket = tickets.find(item => item.id === selected);
  detail.hidden = !ticket;
  if (!ticket) return;
  byId("detail-id").textContent = `HD-${ticket.id} · ${ticket.priority} priority`;
  byId("detail-title").textContent = ticket.subject;
  byId("detail-description").textContent = ticket.description;
  update.elements.assignee.value = ticket.assignee;
  update.elements.status.value = ticket.status;
  byId("activity").replaceChildren(...ticket.activity.map(entry => {
    const li = document.createElement("li");
    li.textContent = entry;
    return li;
  }));
}

function resetFilters() {
  search.value = "";
  statusFilter.value = "";
  priorityFilter.value = "";
}

search.addEventListener("input", () => renderQueue());
statusFilter.addEventListener("change", () => renderQueue());
priorityFilter.addEventListener("change", () => renderQueue());

update.addEventListener("submit", event => {
  event.preventDefault();
  const status = byId("update-status");
  const { assignee, status: ticketStatus } = update.elements;
  queueRequest("update", {
    payload: { id: selected, assignee: assignee.value, status: ticketStatus.value },
    status,
    progress: "Saving ticket…",
    onSuccess: data => feedback(status, data.outcome === "unchanged"
      ? "Ticket is up to date." : `Ticket HD-${data.changedId} saved.`),
  });
});

for (const field of [create.elements.subject, create.elements.description]) {
  field.addEventListener("input", () => field.setCustomValidity(""));
}
create.addEventListener("submit", event => {
  event.preventDefault();
  const { subject, description, priority } = create.elements;
  for (const field of [subject, description]) {
    if (!field.value.trim()) {
      field.setCustomValidity("Enter text for this field.");
      field.reportValidity();
      return;
    }
  }
  const status = byId("create-status");
  queueRequest("create", {
    payload: { ticket: { subject: subject.value.trim(), description: description.value.trim(), priority: priority.value } },
    status,
    progress: "Creating ticket…",
    onSuccess: ({ changedId }) => {
      resetFilters();
      create.reset();
      renderQueue();
      feedback(status, `Ticket HD-${changedId} created.`);
    },
  });
});

reset.addEventListener("click", () => {
  if (!window.confirm("Restore the sample queue? This removes the tickets and changes in your current guest queue.")) return;
  queueRequest("reset", {
    progress: "Restoring sample queue…",
    onSuccess: () => {
      resetFilters();
      create.reset();
      renderQueue();
      feedback(byId("update-status"), "");
      feedback(byId("create-status"), "");
      feedback(connection, "Sample queue restored.");
    },
  });
});

importButton.addEventListener("click", () => {
  queueRequest("import", {
    payload: { tickets: legacyTickets },
    progress: "Importing browser tickets…",
    onSuccess: () => feedback(connection, "Browser tickets imported into this guest queue."),
  });
});

reload.addEventListener("click", loadQueue);
loadQueue();
