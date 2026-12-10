-- Account foundation only: warehouse layouts, catalog and stock are not exposed here.
create table public.ws_users (
  id uuid primary key default gen_random_uuid(),
  line_subject text not null unique,
  display_name text not null default '',
  system_admin boolean not null default false
);
create table public.ws_stores (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 120),
  status text not null default 'pending' check (status in ('pending', 'active')),
  created_at timestamptz not null default now()
);
create table public.ws_members (
  store_id uuid not null references public.ws_stores on delete cascade,
  user_id uuid not null references public.ws_users on delete cascade,
  role text not null check (role in ('owner', 'manager', 'assistant_manager', 'employee')),
  primary key (store_id, user_id)
);
create table public.ws_warehouses (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.ws_stores on delete cascade,
  name text not null check (length(name) between 1 and 120),
  unique (store_id, id)
);
create table public.ws_access (
  store_id uuid not null,
  user_id uuid not null,
  warehouse_id uuid not null,
  primary key (store_id, user_id, warehouse_id),
  foreign key (store_id, user_id) references public.ws_members on delete cascade,
  foreign key (store_id, warehouse_id) references public.ws_warehouses (store_id, id) on delete cascade
);
create table public.ws_sessions (
  token_hash text primary key,
  user_id uuid not null references public.ws_users on delete cascade,
  csrf_hash text not null,
  expires_at timestamptz not null
);
create table public.ws_oauth_transactions (
  cookie_hash text primary key,
  state_hash text not null,
  nonce text not null,
  verifier text not null,
  expires_at timestamptz not null
);
create table public.ws_invites (
  token_hash text primary key,
  store_id uuid not null references public.ws_stores on delete cascade,
  role text not null check (role in ('manager', 'assistant_manager', 'employee')),
  warehouse_ids uuid[] not null,
  expires_at timestamptz not null,
  used_at timestamptz
);

alter table public.ws_users enable row level security;
alter table public.ws_stores enable row level security;
alter table public.ws_members enable row level security;
alter table public.ws_warehouses enable row level security;
alter table public.ws_access enable row level security;
alter table public.ws_sessions enable row level security;
alter table public.ws_oauth_transactions enable row level security;
alter table public.ws_invites enable row level security;
revoke all on public.ws_users, public.ws_stores, public.ws_members, public.ws_warehouses,
  public.ws_access, public.ws_sessions, public.ws_oauth_transactions, public.ws_invites
  from public, anon, authenticated;

create function public.ws_account_rpc(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  actor public.ws_users%rowtype;
  store public.ws_stores%rowtype;
  invite public.ws_invites%rowtype;
  tx public.ws_oauth_transactions%rowtype;
  target public.ws_members%rowtype;
  target_user public.ws_users%rowtype;
  uid uuid;
  sid uuid;
  wid uuid;
  ids uuid[];
  result jsonb;
begin
  if action = 'oauth_start' then
    insert into public.ws_oauth_transactions (cookie_hash, state_hash, nonce, verifier, expires_at)
    values (data->>'cookie_hash', data->>'state_hash', data->>'nonce', data->>'verifier', now() + interval '5 minutes');
    return '{}'::jsonb;
  elsif action = 'oauth_consume' then
    delete from public.ws_oauth_transactions
    where cookie_hash = data->>'cookie_hash' and state_hash = data->>'state_hash' and expires_at > now()
    returning * into tx;
    if not found then raise exception 'invalid transaction' using errcode = 'P0001'; end if;
    return jsonb_build_object('nonce', tx.nonce, 'verifier', tx.verifier);
  elsif action = 'session_create' then
    insert into public.ws_users (line_subject, display_name) values (data->>'subject', data->>'name')
    on conflict (line_subject) do update set display_name = excluded.display_name returning id into uid;
    insert into public.ws_sessions (token_hash, user_id, csrf_hash, expires_at)
    values (data->>'token_hash', uid, data->>'csrf_hash', now() + interval '12 hours');
    return '{}'::jsonb;
  end if;

  select u.* into actor from public.ws_sessions s join public.ws_users u on u.id = s.user_id
  where s.token_hash = data->>'session_hash' and s.expires_at > now()
    and (action = 'me' or s.csrf_hash = data->>'csrf_hash')
  for share of s, u;
  if not found then
    if action = 'me' then return null; end if;
    raise exception 'unauthorized' using errcode = 'P0001';
  end if;

  if action = 'me' then
    select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'status', s.status,
      'role', case when actor.system_admin then 'system_admin' else m.role end)), '[]'::jsonb)
      into result from public.ws_stores s left join public.ws_members m on m.store_id = s.id and m.user_id = actor.id
      where actor.system_admin or m.user_id is not null;
    return jsonb_build_object('name', actor.display_name, 'system_admin', actor.system_admin, 'stores', result);
  elsif action = 'logout' then
    delete from public.ws_sessions where token_hash = data->>'session_hash';
    return '{}'::jsonb;
  elsif action = 'register_store' then
    insert into public.ws_stores (name) values (data->>'name') returning id into sid;
    insert into public.ws_members (store_id, user_id, role) values (sid, actor.id, 'owner');
    return jsonb_build_object('id', sid, 'status', 'pending');
  elsif action = 'pending_stores' then
    if not actor.system_admin then raise exception 'forbidden' using errcode = 'P0001'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'created_at', created_at)), '[]'::jsonb)
      into result from public.ws_stores where status = 'pending';
    return result;
  elsif action = 'approve_store' then
    if not actor.system_admin then raise exception 'forbidden' using errcode = 'P0001'; end if;
    update public.ws_stores set status = 'active' where id = (data->>'store_id')::uuid and status = 'pending';
    if not found then raise exception 'store not pending' using errcode = 'P0001'; end if;
    return '{}'::jsonb;
  elsif action = 'create_warehouse' then
    sid := (data->>'store_id')::uuid;
    if not exists (select 1 from public.ws_stores s where s.id = sid and s.status = 'active'
      and (actor.system_admin or exists (select 1 from public.ws_members m where m.store_id = s.id and m.user_id = actor.id and m.role = 'owner')))
      then raise exception 'forbidden' using errcode = 'P0001'; end if;
    insert into public.ws_warehouses (store_id, name) values (sid, data->>'name') returning id into wid;
    return jsonb_build_object('id', wid);
  elsif action = 'warehouses' then
    sid := (data->>'store_id')::uuid;
    if not exists (select 1 from public.ws_stores s where s.id = sid and s.status = 'active'
      and (actor.system_admin or exists (select 1 from public.ws_members m where m.store_id = s.id and m.user_id = actor.id)))
      then raise exception 'forbidden' using errcode = 'P0001'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name)), '[]'::jsonb) into result
      from public.ws_warehouses w where w.store_id = sid and
      (actor.system_admin or exists (select 1 from public.ws_members m where m.store_id = sid and m.user_id = actor.id and m.role = 'owner')
      or exists (select 1 from public.ws_access a where a.store_id = sid and a.user_id = actor.id and a.warehouse_id = w.id));
    return result;
  elsif action in ('members', 'update_member', 'revoke_member') then
    sid := (data->>'store_id')::uuid;
    select * into store from public.ws_stores where id = sid and status = 'active' for update;
    if not found then raise exception 'forbidden' using errcode = 'P0001'; end if;
    if not actor.system_admin then
      perform 1 from public.ws_members m where m.store_id = sid and m.user_id = actor.id and m.role = 'owner' for share;
      if not found then raise exception 'forbidden' using errcode = 'P0001'; end if;
    end if;
    if action = 'members' then
      select coalesce(jsonb_agg(jsonb_build_object(
        'userId', m.user_id, 'name', u.display_name, 'role', m.role,
        'isSelf', m.user_id = actor.id, 'systemAdmin', u.system_admin,
        'manageable', m.user_id <> actor.id and not u.system_admin and (actor.system_admin or m.role <> 'owner'),
        'warehouseIds', coalesce((select jsonb_agg(a.warehouse_id order by a.warehouse_id)
          from public.ws_access a where a.store_id = sid and a.user_id = m.user_id), '[]'::jsonb)
      ) order by u.display_name, m.user_id), '[]'::jsonb) into result
      from public.ws_members m join public.ws_users u on u.id = m.user_id where m.store_id = sid;
      return result;
    end if;
    uid := (data->>'user_id')::uuid;
    select * into target from public.ws_members where store_id = sid and user_id = uid for update;
    if not found then raise exception 'forbidden' using errcode = 'P0001'; end if;
    select * into target_user from public.ws_users where id = uid for share;
    if uid = actor.id or target_user.system_admin or (not actor.system_admin and target.role = 'owner')
      then raise exception 'forbidden' using errcode = 'P0001'; end if;
    if action = 'revoke_member' then
      if target.role = 'owner' and (select count(*) from public.ws_members where store_id = sid and role = 'owner') <= 1
        then return jsonb_build_object('error', 'last_owner'); end if;
      delete from public.ws_members where store_id = sid and user_id = uid;
      return '{}'::jsonb;
    end if;
    if data->>'role' is null or data->>'role' not in ('owner', 'manager', 'assistant_manager', 'employee')
      or (data->>'role' = 'owner' and not actor.system_admin)
      then raise exception 'forbidden' using errcode = 'P0001'; end if;
    if target.role = 'owner' and data->>'role' <> 'owner' and
      (select count(*) from public.ws_members where store_id = sid and role = 'owner') <= 1
      then return jsonb_build_object('error', 'last_owner'); end if;
    if jsonb_typeof(data->'warehouse_ids') is distinct from 'array' or jsonb_array_length(data->'warehouse_ids') > 100
      then raise exception 'invalid warehouses' using errcode = 'P0001'; end if;
    select array_agg(distinct value::uuid) into ids from jsonb_array_elements_text(data->'warehouse_ids');
    if (data->>'role' = 'owner' and coalesce(cardinality(ids), 0) <> 0) or
      (data->>'role' <> 'owner' and coalesce(cardinality(ids), 0) = 0) or exists (
        select 1 from unnest(ids) i where not exists (select 1 from public.ws_warehouses w where w.id = i and w.store_id = sid))
      then raise exception 'invalid warehouses' using errcode = 'P0001'; end if;
    update public.ws_members set role = data->>'role' where store_id = sid and user_id = uid;
    delete from public.ws_access where store_id = sid and user_id = uid;
    if data->>'role' <> 'owner' then
      insert into public.ws_access (store_id, user_id, warehouse_id)
        select sid, uid, unnest(ids);
    end if;
    return '{}'::jsonb;
  elsif action = 'create_invite' then
    sid := (data->>'store_id')::uuid;
    if not exists (select 1 from public.ws_stores s where s.id = sid and s.status = 'active'
      and (actor.system_admin or exists (select 1 from public.ws_members m where m.store_id = s.id and m.user_id = actor.id and m.role = 'owner')))
      then raise exception 'forbidden' using errcode = 'P0001'; end if;
    if data->>'role' not in ('manager', 'assistant_manager', 'employee') then raise exception 'invalid role' using errcode = 'P0001'; end if;
    select array_agg(distinct value::uuid) into ids from jsonb_array_elements_text(data->'warehouse_ids');
    if coalesce(cardinality(ids), 0) = 0 or exists (select 1 from unnest(ids) i where not exists
      (select 1 from public.ws_warehouses w where w.id = i and w.store_id = sid))
      then raise exception 'invalid warehouses' using errcode = 'P0001'; end if;
    insert into public.ws_invites (token_hash, store_id, role, warehouse_ids, expires_at)
    values (data->>'invite_hash', sid, data->>'role', ids, now() + interval '24 hours');
    return '{}'::jsonb;
  elsif action = 'accept_invite' then
    select * into invite from public.ws_invites i where i.token_hash = data->>'invite_hash' for update;
    if not found or invite.used_at is not null or invite.expires_at <= now() or
      not exists (select 1 from public.ws_stores s where s.id = invite.store_id and s.status = 'active')
      then raise exception 'invalid invitation' using errcode = 'P0001'; end if;
    if exists (select 1 from public.ws_members m where m.store_id = invite.store_id and m.user_id = actor.id)
      then raise exception 'already a member' using errcode = 'P0001'; end if;
    if exists (select 1 from unnest(invite.warehouse_ids) i where not exists
      (select 1 from public.ws_warehouses w where w.id = i and w.store_id = invite.store_id))
      then raise exception 'invalid invitation' using errcode = 'P0001'; end if;
    insert into public.ws_members (store_id, user_id, role) values (invite.store_id, actor.id, invite.role);
    insert into public.ws_access (store_id, user_id, warehouse_id)
      select invite.store_id, actor.id, unnest(invite.warehouse_ids);
    update public.ws_invites set used_at = now() where token_hash = invite.token_hash;
    return jsonb_build_object('store_id', invite.store_id);
  end if;
  raise exception 'unknown action' using errcode = 'P0001';
end;
$$;
revoke all on function public.ws_account_rpc(text, jsonb) from public, anon, authenticated;
grant execute on function public.ws_account_rpc(text, jsonb) to service_role;
