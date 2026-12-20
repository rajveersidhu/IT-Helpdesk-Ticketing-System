create schema helpdesk_demo;
revoke all on schema helpdesk_demo from public, anon, authenticated;
grant usage on schema helpdesk_demo to service_role;

create table helpdesk_demo.workspaces (
  id text primary key check (id ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days',
  version integer not null default 0,
  next_ticket integer not null default 1049,
  write_window timestamptz not null default now(),
  writes integer not null default 0
);

create index workspaces_expiry on helpdesk_demo.workspaces (expires_at);
create index workspaces_creation on helpdesk_demo.workspaces (created_at);

create table helpdesk_demo.tickets (
  workspace_id text not null references helpdesk_demo.workspaces(id) on delete cascade,
  id integer not null check (id >= 1045),
  subject text not null check (char_length(btrim(subject)) between 1 and 90),
  description text not null check (char_length(btrim(description)) between 1 and 500),
  priority text not null check (priority in ('Low', 'Medium', 'High')),
  status text not null default 'Open' check (status in ('Open', 'In progress', 'Resolved')),
  assignee text not null default 'Unassigned' check (assignee in ('Unassigned', 'Maya Chen', 'Jordan Lee', 'Sam Patel')),
  activity text[] not null default array['Request received.']::text[] check (cardinality(activity) <= 40),
  primary key (workspace_id, id)
);

alter table helpdesk_demo.workspaces enable row level security;
alter table helpdesk_demo.tickets enable row level security;
grant select, insert, update, delete on helpdesk_demo.workspaces, helpdesk_demo.tickets to service_role;

create function helpdesk_demo.seed(p_workspace text) returns void
language sql set search_path = ''
as $$
  insert into helpdesk_demo.tickets (workspace_id, id, subject, description, priority, status, assignee, activity)
  values
    (p_workspace, 1048, 'Classroom projector has no signal',
      'The instructor display in Room A204 loses the HDMI signal when a laptop is connected.',
      'High', 'Open', 'Unassigned', array['Request received.']),
    (p_workspace, 1047, 'New staff member needs shared drive access',
      'Grant Finance read access to the month-end reporting folder after manager approval.',
      'Medium', 'In progress', 'Maya Chen', array['Request received.', 'Assigned to Maya Chen. Status set to In progress.']),
    (p_workspace, 1046, 'Library printer shows an offline status',
      'The north-floor printer is powered on. The service queue shows it is unreachable.',
      'Medium', 'Open', 'Unassigned', array['Request received.']),
    (p_workspace, 1045, 'Replace a damaged laptop charger',
      'Swap the 65W USB-C charger at the service counter. The laptop works on a spare.',
      'Low', 'Resolved', 'Jordan Lee', array['Request received.', 'Assigned to Jordan Lee. Status set to Resolved.']);
$$;

revoke execute on function helpdesk_demo.seed(text) from public, anon, authenticated;
grant execute on function helpdesk_demo.seed(text) to service_role;

create function public.helpdesk_demo_queue(p_workspace text, p_action text, p_version integer, p_payload jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  workspace helpdesk_demo.workspaces%rowtype;
  ticket helpdesk_demo.tickets%rowtype;
  changed_id integer;
  new_activity text[];
  current_timepoint timestamptz := now();
  outcome text := 'ok';
  queue jsonb;
begin
  select * into workspace from helpdesk_demo.workspaces
    where id = p_workspace and expires_at > current_timepoint for update;

  if not found then
    if p_action <> 'load' then
      return jsonb_build_object('outcome', 'expired');
    end if;

    -- Serialize new queues so concurrent requests cannot exceed the creation cap.
    perform pg_advisory_xact_lock(941308452);
    select * into workspace from helpdesk_demo.workspaces
      where id = p_workspace and expires_at > current_timepoint for update;
    if not found then
      delete from helpdesk_demo.workspaces where expires_at <= current_timepoint;
      if (select count(*) from helpdesk_demo.workspaces where created_at > current_timepoint - interval '1 minute') >= 120
        or (select count(*) from helpdesk_demo.workspaces) >= 10000 then
        return jsonb_build_object('outcome', 'rate_limit');
      end if;
      insert into helpdesk_demo.workspaces (id) values (p_workspace) returning * into workspace;
      perform helpdesk_demo.seed(p_workspace);
    end if;
  end if;

  if p_action <> 'load' then
    if p_version is distinct from workspace.version then
      outcome := 'conflict';
    elsif workspace.write_window > current_timepoint - interval '1 hour' and workspace.writes >= 120 then
      return jsonb_build_object('outcome', 'rate_limit');
    elsif p_action = 'create' then
      if (select count(*) from helpdesk_demo.tickets where workspace_id = p_workspace) >= 100 then
        return jsonb_build_object('outcome', 'queue_full');
      end if;
      changed_id := workspace.next_ticket;
      workspace.next_ticket := workspace.next_ticket + 1;
      insert into helpdesk_demo.tickets (workspace_id, id, subject, description, priority)
        values (p_workspace, changed_id, p_payload->>'subject', p_payload->>'description', p_payload->>'priority');
    elsif p_action = 'update' then
      select * into ticket from helpdesk_demo.tickets where workspace_id = p_workspace and id = (p_payload->>'id')::integer;
      if not found then
        return jsonb_build_object('outcome', 'missing');
      end if;
      new_activity := ticket.activity;
      if ticket.assignee <> p_payload->>'assignee' then
        new_activity := array_append(new_activity, case when p_payload->>'assignee' = 'Unassigned'
          then 'Assignment cleared.' else format('Assigned to %s.', p_payload->>'assignee') end);
      end if;
      if ticket.status <> p_payload->>'status' then
        new_activity := array_append(new_activity, format('Status changed from %s to %s.', ticket.status, p_payload->>'status'));
      end if;
      if new_activity = ticket.activity then
        outcome := 'unchanged';
      else
        changed_id := ticket.id;
        update helpdesk_demo.tickets set assignee = p_payload->>'assignee', status = p_payload->>'status',
          activity = new_activity[greatest(1, cardinality(new_activity) - 39):cardinality(new_activity)]
          where workspace_id = p_workspace and id = changed_id;
      end if;
    elsif p_action = 'reset' then
      delete from helpdesk_demo.tickets where workspace_id = p_workspace;
      perform helpdesk_demo.seed(p_workspace);
    elsif p_action = 'import' and workspace.version = 0 then
      delete from helpdesk_demo.tickets where workspace_id = p_workspace;
      insert into helpdesk_demo.tickets (workspace_id, id, subject, description, priority, status, assignee, activity)
        select p_workspace, item.id, item.subject, item.description, item.priority, item.status, item.assignee, item.activity
        from jsonb_to_recordset(p_payload->'tickets') as item(
          id integer, subject text, description text, priority text, status text, assignee text, activity text[]
        );
      workspace.next_ticket := greatest(1049, 1 + (select max(id) from helpdesk_demo.tickets where workspace_id = p_workspace));
    else
      return jsonb_build_object('outcome', 'invalid');
    end if;

    if outcome = 'ok' then
      update helpdesk_demo.workspaces
        set version = version + 1, next_ticket = workspace.next_ticket,
          expires_at = current_timepoint + interval '30 days',
          writes = case when write_window <= current_timepoint - interval '1 hour' then 1 else writes + 1 end,
          write_window = case when write_window <= current_timepoint - interval '1 hour' then current_timepoint else write_window end
        where id = p_workspace
        returning * into workspace;
    end if;
  end if;

  select coalesce(jsonb_agg(to_jsonb(item) order by item.id desc), '[]'::jsonb) into queue
    from (select id, subject, description, priority, status, assignee, activity
      from helpdesk_demo.tickets where workspace_id = p_workspace) item;
  return jsonb_build_object('outcome', outcome, 'version', workspace.version, 'tickets', queue, 'changedId', changed_id);
end;
$$;

revoke execute on function public.helpdesk_demo_queue(text, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.helpdesk_demo_queue(text, text, integer, jsonb) to service_role;
