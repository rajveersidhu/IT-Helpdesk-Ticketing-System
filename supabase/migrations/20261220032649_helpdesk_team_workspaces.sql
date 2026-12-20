create schema helpdesk_team;
revoke all on schema helpdesk_team from public, anon, authenticated;
grant usage on schema helpdesk_team to service_role;

create table helpdesk_team.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique not null check (username ~ '^[a-z0-9][a-z0-9_-]{2,31}$'),
  display_name text not null check (char_length(display_name) between 1 and 60),
  recovery_hash text unique not null check (recovery_hash ~ '^[0-9a-f]{64}$')
);

create table helpdesk_team.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 80),
  created_at timestamptz not null default now(),
  next_ticket integer not null default 1
);

create table helpdesk_team.members (
  team uuid not null references helpdesk_team.teams(id) on delete cascade,
  actor uuid not null references helpdesk_team.profiles(id) on delete cascade,
  role text not null check (role in ('owner', 'staff')),
  primary key (team, actor)
);
create index team_members_actor on helpdesk_team.members (actor, team);

create table helpdesk_team.invites (
  id uuid primary key default gen_random_uuid(),
  team uuid not null references helpdesk_team.teams(id) on delete cascade,
  token_hash text unique not null check (token_hash ~ '^[0-9a-f]{64}$'),
  label text not null check (char_length(label) between 1 and 60),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  consumed_at timestamptz
);
create index team_invites_by_team on helpdesk_team.invites (team, created_at desc);

create table helpdesk_team.tickets (
  id uuid primary key default gen_random_uuid(),
  team uuid not null references helpdesk_team.teams(id) on delete cascade,
  number integer not null,
  version integer not null default 0,
  subject text not null check (char_length(subject) between 1 and 120),
  description text not null check (char_length(description) between 1 and 2000),
  requester text not null default '' check (char_length(requester) <= 100),
  priority text not null check (priority in ('Low','Normal','High','Urgent')),
  status text not null default 'Open' check (status in ('Open','In progress','Waiting','Resolved')),
  assignee uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (team, number),
  foreign key (team, assignee) references helpdesk_team.members(team, actor) on delete set null (assignee)
);
create index team_tickets_recent on helpdesk_team.tickets (team, updated_at desc, number desc);

create table helpdesk_team.history (
  id bigint generated always as identity primary key,
  ticket uuid not null references helpdesk_team.tickets(id) on delete cascade,
  author text not null,
  message text not null check (char_length(message) between 1 and 1000),
  created_at timestamptz not null default now(),
  request_id uuid,
  unique (ticket, request_id)
);
create index team_history_ticket on helpdesk_team.history (ticket, id desc);

alter table helpdesk_team.profiles enable row level security;
alter table helpdesk_team.teams enable row level security;
alter table helpdesk_team.members enable row level security;
alter table helpdesk_team.invites enable row level security;
alter table helpdesk_team.tickets enable row level security;
alter table helpdesk_team.history enable row level security;
grant select, insert, update, delete on all tables in schema helpdesk_team to service_role;
grant usage, select on all sequences in schema helpdesk_team to service_role;

create function helpdesk_team.accept_invite(p_actor uuid, p_hash text) returns uuid
language plpgsql set search_path = ''
as $$
declare
  invitation helpdesk_team.invites%rowtype;
begin
  select * into invitation from helpdesk_team.invites
    where token_hash = p_hash and consumed_at is null and expires_at > now() for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'The invitation is invalid, expired, or already used.';
  end if;
  if not exists (select 1 from helpdesk_team.members where team = invitation.team and actor = p_actor) then
    if (select count(*) from helpdesk_team.members where actor = p_actor) >= 20 then
      raise exception using errcode = 'P0001', message = 'This account has reached its workspace limit.';
    end if;
    perform 1 from helpdesk_team.teams where id = invitation.team for update;
    if (select count(*) from helpdesk_team.members where team = invitation.team) >= 50 then
      raise exception using errcode = 'P0001', message = 'This workspace has reached its member limit.';
    end if;
    insert into helpdesk_team.members(team, actor, role) values (invitation.team, p_actor, 'staff')
      on conflict (team, actor) do nothing;
    update helpdesk_team.invites set consumed_at = now() where id = invitation.id;
  end if;
  return invitation.team;
end;
$$;

revoke execute on function helpdesk_team.accept_invite(uuid, text) from public, anon, authenticated;
grant execute on function helpdesk_team.accept_invite(uuid, text) to service_role;

create function helpdesk_team.enroll_staff() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  enrollment jsonb := new.raw_app_meta_data->'helpdesk_enrollment_v2';
  selected_team uuid;
begin
  if enrollment is null then return new; end if;
  insert into helpdesk_team.profiles(id, username, display_name, recovery_hash)
    values (new.id, enrollment->>'username', enrollment->>'name', enrollment->>'recovery');
  if enrollment->>'mode' = 'owner' then
    perform pg_advisory_xact_lock(941308453);
    if (select count(*) from helpdesk_team.teams where created_at > now() - interval '1 hour') >= 30
      or (select count(*) from helpdesk_team.teams) >= 500 then
      raise exception using errcode = 'P0001', message = 'Workspace creation temporarily unavailable.';
    end if;
    insert into helpdesk_team.teams(name) values (enrollment->>'team') returning id into selected_team;
    insert into helpdesk_team.members(team, actor, role) values (selected_team, new.id, 'owner');
  elsif enrollment->>'mode' = 'staff' then
    perform helpdesk_team.accept_invite(new.id, enrollment->>'invitation');
  else
    raise exception using errcode = 'P0001', message = 'Invalid enrollment mode.';
  end if;
  return new;
end;
$$;
revoke execute on function helpdesk_team.enroll_staff() from public, anon, authenticated;
create trigger helpdesk_staff_enrollment after insert on auth.users
  for each row execute function helpdesk_team.enroll_staff();

create function public.helpdesk_team_recovery(p_username text, p_old text, p_new text) returns uuid
language sql set search_path = ''
as $$
  update helpdesk_team.profiles set recovery_hash = p_new
  where username = p_username and recovery_hash = p_old
  returning id
$$;
revoke execute on function public.helpdesk_team_recovery(text, text, text) from public, anon, authenticated;
grant execute on function public.helpdesk_team_recovery(text, text, text) to service_role;

create function helpdesk_team.invalidate_staff_sessions() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from helpdesk_team.profiles where id = new.id) then
    delete from auth.sessions where user_id = new.id;
  end if;
  return new;
end;
$$;
revoke execute on function helpdesk_team.invalidate_staff_sessions() from public, anon, authenticated;
create trigger helpdesk_staff_credentials_changed after update of encrypted_password on auth.users
  for each row when (old.encrypted_password is distinct from new.encrypted_password)
  execute function helpdesk_team.invalidate_staff_sessions();

create function public.helpdesk_team_command(
  p_actor uuid, p_session uuid, p_action text, p_team uuid, p_payload jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  person helpdesk_team.profiles%rowtype;
  ticket helpdesk_team.tickets%rowtype;
  access_role text;
  new_status text;
  new_priority text;
  new_assignee uuid;
  next_number integer;
  target_ticket uuid;
  invitation uuid;
  result jsonb;
  result_count integer;
  filter_query text := coalesce(p_payload->>'query','');
  filter_status text := nullif(p_payload->>'status','');
  filter_priority text := nullif(p_payload->>'priority','');
  filter_mine boolean := coalesce((p_payload->>'mine')::boolean, false);
  page_offset integer := coalesce((p_payload->>'offset')::integer, 0);
  details text[];
begin
  if not exists (select 1 from auth.sessions where id = p_session and user_id = p_actor) then
    return jsonb_build_object('error','session');
  end if;
  select * into person from helpdesk_team.profiles where id = p_actor;
  if not found then return jsonb_build_object('error','forbidden'); end if;

  if p_action = 'account' then
    select coalesce(jsonb_agg(jsonb_build_object('id', team.id, 'name', team.name, 'role', member.role)
      order by team.name, team.id), '[]'::jsonb)
      into result from helpdesk_team.members member join helpdesk_team.teams team on team.id = member.team
      where member.actor = p_actor;
    return jsonb_build_object('account', jsonb_build_object('id', person.id, 'username', person.username,
      'name', person.display_name), 'teams', result);
  elsif p_action = 'join' then
    return jsonb_build_object('team', helpdesk_team.accept_invite(p_actor, p_payload->>'invitation'));
  end if;

  select role into access_role from helpdesk_team.members where team = p_team and actor = p_actor;
  if not found then return jsonb_build_object('error','forbidden'); end if;

  if p_action = 'members' then
    select coalesce(jsonb_agg(jsonb_build_object('id', profile.id, 'name', profile.display_name,
      'username', profile.username, 'role', member.role) order by profile.display_name, profile.id), '[]'::jsonb)
      into result from helpdesk_team.members member join helpdesk_team.profiles profile on profile.id = member.actor
      where member.team = p_team;
    return jsonb_build_object('members', result);
  elsif p_action = 'list' then
    with matching as materialized (
      select t.id, t.number, t.subject, t.status, t.priority, t.assignee, t.updated_at
      from helpdesk_team.tickets t where t.team = p_team
        and (filter_status is null or t.status = filter_status)
        and (filter_priority is null or t.priority = filter_priority)
        and (not filter_mine or t.assignee = p_actor)
        and (filter_query = '' or strpos(lower(t.subject || ' ' || t.requester || ' ' || 'HD-' || t.number), lower(filter_query)) > 0)
    )
    select (select count(*) from matching), coalesce((select jsonb_agg(item order by updated_at desc, number desc)
      from (select * from matching order by updated_at desc, number desc limit 20 offset page_offset) item), '[]'::jsonb)
      into result_count, result;
    return jsonb_build_object('tickets', result, 'total', result_count);
  elsif p_action = 'create' then
    perform 1 from helpdesk_team.teams where id = p_team for update;
    target_ticket := (p_payload->>'id')::uuid;
    select * into ticket from helpdesk_team.tickets where id = target_ticket and team = p_team;
    if found then
      return jsonb_build_object('id',target_ticket);
    end if;
    if (select count(*) from helpdesk_team.tickets where team = p_team) >= 5000 then
      return jsonb_build_object('error','limit');
    end if;
    update helpdesk_team.teams set next_ticket = next_ticket + 1 where id = p_team
      returning next_ticket - 1 into next_number;
    insert into helpdesk_team.tickets(id, team, number, subject, description, requester, priority)
      values (target_ticket, p_team, next_number, p_payload->>'subject', p_payload->>'description', p_payload->>'requester', p_payload->>'priority');
    insert into helpdesk_team.history(ticket, author, message) values (target_ticket, person.display_name, 'Ticket created.');
    return jsonb_build_object('id',target_ticket);
  elsif p_action in ('detail','update','comment') then
    select * into ticket from helpdesk_team.tickets
      where team = p_team and id = (p_payload->>'id')::uuid for update;
    if not found then return jsonb_build_object('error','missing'); end if;
    if p_action = 'update' then
      if ticket.version is distinct from (p_payload->>'version')::integer then
        return jsonb_build_object('error','conflict');
      end if;
      new_status := p_payload->>'status';
      new_priority := p_payload->>'priority';
      new_assignee := nullif(p_payload->>'assignee','')::uuid;
      if new_assignee is not null and not exists (select 1 from helpdesk_team.members where team = p_team and actor = new_assignee) then
        return jsonb_build_object('error','assignee');
      end if;
      details := array[]::text[];
      if ticket.status <> new_status then details := array_append(details, 'Status changed to ' || new_status || '.'); end if;
      if ticket.priority <> new_priority then details := array_append(details, 'Priority changed to ' || new_priority || '.'); end if;
      if ticket.assignee is distinct from new_assignee then
        details := array_append(details, case when new_assignee is null then 'Assignee cleared.' else
          'Assigned to ' || (select display_name from helpdesk_team.profiles where id = new_assignee) || '.' end);
      end if;
      if cardinality(details) > 0 then
        update helpdesk_team.tickets set version = version + 1, status = new_status, priority = new_priority,
          assignee = new_assignee, updated_at = now() where id = ticket.id returning * into ticket;
        insert into helpdesk_team.history(ticket, author, message)
          values (ticket.id, person.display_name, array_to_string(details, ' '));
      end if;
    elsif p_action = 'comment' and not exists (
      select 1 from helpdesk_team.history h where h.ticket = ticket.id and h.request_id = (p_payload->>'requestId')::uuid
    ) then
      if (select count(*) from helpdesk_team.history h where h.ticket = ticket.id) >= 500 then
        return jsonb_build_object('error','limit');
      end if;
      insert into helpdesk_team.history(ticket, author, message, request_id)
        values (ticket.id, person.display_name, p_payload->>'comment', (p_payload->>'requestId')::uuid);
      update helpdesk_team.tickets set updated_at = now() where id = ticket.id returning * into ticket;
    end if;
    select coalesce(jsonb_agg(item order by id desc), '[]'::jsonb) into result
      from (select id, author, message, created_at from helpdesk_team.history h
        where h.ticket = ticket.id order by id desc limit 100) item;
    return jsonb_build_object('ticket', to_jsonb(ticket) - 'team', 'history', result);
  elsif p_action in ('invites','invite','revoke','remove') then
    if access_role <> 'owner' then return jsonb_build_object('error','forbidden'); end if;
    if p_action = 'invite' then
      perform 1 from helpdesk_team.teams where id = p_team for update;
      delete from helpdesk_team.invites where team = p_team and expires_at <= now();
      if (select count(*) from helpdesk_team.invites where team = p_team) >= 100 then
        return jsonb_build_object('error','limit');
      end if;
      insert into helpdesk_team.invites(team, token_hash, label)
        values (p_team, p_payload->>'hash', p_payload->>'label') returning id into invitation;
      return jsonb_build_object('id',invitation);
    elsif p_action = 'revoke' then
      delete from helpdesk_team.invites where team = p_team and id = (p_payload->>'id')::uuid and consumed_at is null;
      return jsonb_build_object('ok',found);
    elsif p_action = 'remove' then
      if not exists (select 1 from helpdesk_team.members
          where team=p_team and actor=(p_payload->>'id')::uuid and role='staff') then
        return jsonb_build_object('error','missing');
      end if;
      with unassigned as (
        update helpdesk_team.tickets set assignee = null, version = version + 1, updated_at = now()
        where team=p_team and assignee=(p_payload->>'id')::uuid returning id
      )
      insert into helpdesk_team.history(ticket,author,message)
        select id,person.display_name,'Assignee cleared after removal from the workspace.' from unassigned;
      delete from helpdesk_team.members where team=p_team and actor=(p_payload->>'id')::uuid and role='staff';
      return jsonb_build_object('ok',true);
    end if;
    select coalesce(jsonb_agg(item order by created_at desc), '[]'::jsonb) into result from
      (select id, label, created_at, expires_at, consumed_at from helpdesk_team.invites where team = p_team order by created_at desc limit 100) item;
    return jsonb_build_object('invites',result);
  end if;
  return jsonb_build_object('error','invalid');
end;
$$;
revoke execute on function public.helpdesk_team_command(uuid, uuid, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.helpdesk_team_command(uuid, uuid, text, uuid, jsonb) to service_role;
