create table public.ws_warehouse_data (
  warehouse_id uuid primary key references public.ws_warehouses on delete cascade,
  state jsonb not null
);
create table public.ws_store_data (
  store_id uuid primary key references public.ws_stores on delete cascade,
  revision bigint not null default 0,
  catalog jsonb not null default '[]'::jsonb
);
alter table public.ws_warehouse_data enable row level security;
alter table public.ws_store_data enable row level security;
revoke all on public.ws_warehouse_data, public.ws_store_data from public, anon, authenticated;

create function public.ws_initialize_store_data() returns trigger
language plpgsql security definer set search_path = pg_catalog
as $$
begin
  insert into public.ws_store_data (store_id) values (new.id);
  return new;
end;
$$;
revoke all on function public.ws_initialize_store_data() from public, anon, authenticated;
create trigger ws_store_data_initialize after insert on public.ws_stores
for each row execute function public.ws_initialize_store_data();
insert into public.ws_store_data (store_id) select id from public.ws_stores;

create function public.ws_initialize_warehouse() returns trigger
language plpgsql security definer set search_path = pg_catalog
as $$
begin
  insert into public.ws_warehouse_data (warehouse_id, state)
  values (new.id, jsonb_build_object('name', left(new.name, 20), 'width', 8, 'depth', 8,
    'gridVersion', 3, 'objects', '[]'::jsonb, 'movements', '[]'::jsonb));
  return new;
end;
$$;
revoke all on function public.ws_initialize_warehouse() from public, anon, authenticated;
create trigger ws_warehouse_initialize after insert on public.ws_warehouses
for each row execute function public.ws_initialize_warehouse();
insert into public.ws_warehouse_data (warehouse_id, state)
select id, jsonb_build_object('name', left(name, 20), 'width', 8, 'depth', 8,
  'gridVersion', 3, 'objects', '[]'::jsonb, 'movements', '[]'::jsonb)
from public.ws_warehouses;

create function public.ws_warehouse_rpc(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  actor public.ws_users%rowtype;
  warehouse public.ws_warehouses%rowtype;
  store public.ws_stores%rowtype;
  member public.ws_members%rowtype;
  current_data public.ws_warehouse_data%rowtype;
  store_data public.ws_store_data%rowtype;
  role_name text;
  operation text := data->>'operation';
begin
  select u.* into actor from public.ws_sessions s join public.ws_users u on u.id = s.user_id
  where s.token_hash = data->>'session_hash' and s.csrf_hash = data->>'csrf_hash' and s.expires_at > now()
  for share of s, u;
  if not found then raise exception 'unauthorized' using errcode = 'P0001'; end if;
  select * into warehouse from public.ws_warehouses where id = (data->>'warehouse_id')::uuid for share;
  if not found then raise exception 'forbidden' using errcode = 'P0001'; end if;
  select * into store from public.ws_stores where id = warehouse.store_id and status = 'active' for share;
  if not found then raise exception 'forbidden' using errcode = 'P0001'; end if;
  if actor.system_admin then
    role_name := 'system_admin';
  else
    select * into member from public.ws_members where store_id = store.id and user_id = actor.id for share;
    if not found then raise exception 'forbidden' using errcode = 'P0001'; end if;
    role_name := member.role;
    if role_name <> 'owner' then
      perform 1 from public.ws_access where store_id = store.id and user_id = actor.id and warehouse_id = warehouse.id for share;
      if not found then raise exception 'forbidden' using errcode = 'P0001'; end if;
    end if;
  end if;
  if action is null or action not in ('read', 'commit') then raise exception 'unknown action' using errcode = 'P0001'; end if;
  if action = 'commit' and data->>'role' is distinct from role_name then
    raise exception 'forbidden' using errcode = 'P0001';
  end if;
  if action = 'commit' and
    not coalesce((role_name in ('system_admin', 'owner', 'manager') and operation in ('layout', 'catalog', 'assignment', 'purchase', 'sale', 'issue', 'transfer', 'count', 'receive_new')
      or role_name = 'assistant_manager' and operation in ('purchase', 'sale', 'issue', 'transfer', 'count')
      or role_name = 'employee' and operation in ('purchase', 'sale', 'issue', 'transfer')), false)
    then raise exception 'forbidden' using errcode = 'P0001'; end if;
  if action = 'read' then
    select * into current_data from public.ws_warehouse_data where warehouse_id = warehouse.id;
    select * into store_data from public.ws_store_data where store_id = store.id;
  else
    select * into store_data from public.ws_store_data where store_id = store.id for update;
    if not found then raise exception 'warehouse data unavailable' using errcode = 'P0001'; end if;
    if store_data.revision is distinct from (data->>'revision')::bigint then return jsonb_build_object('conflict', true); end if;
    if operation = 'catalog' and exists (
      select 1 from public.ws_warehouse_data wd
      join public.ws_warehouses w on w.id = wd.warehouse_id
      cross join lateral jsonb_array_elements(case when wd.warehouse_id = warehouse.id then data->'state'->'objects' else wd.state->'objects' end) item
      cross join lateral jsonb_array_elements_text(coalesce(item->'productIds', '[]'::jsonb)) linked(id)
      where w.store_id = store.id and not exists (
        select 1 from jsonb_array_elements(data->'state'->'catalog') product where product->>'id' = linked.id
      )
    ) then return jsonb_build_object('linked_elsewhere', true); end if;
    update public.ws_store_data set revision = revision + 1,
      catalog = case when operation in ('catalog', 'receive_new') then data->'state'->'catalog' else catalog end
    where store_id = store.id returning * into store_data;
    update public.ws_warehouse_data set state = (data->'state') - 'catalog'
    where warehouse_id = warehouse.id returning * into current_data;
  end if;
  if current_data.warehouse_id is null or store_data.store_id is null then raise exception 'warehouse data unavailable' using errcode = 'P0001'; end if;
  return jsonb_build_object('role', role_name, 'revision', store_data.revision, 'state', current_data.state || jsonb_build_object('catalog', store_data.catalog));
end;
$$;
revoke all on function public.ws_warehouse_rpc(text, jsonb) from public, anon, authenticated;
grant execute on function public.ws_warehouse_rpc(text, jsonb) to service_role;
