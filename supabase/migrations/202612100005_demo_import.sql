begin;

create table public.ws_demo_import_audit (
  id bigint generated always as identity primary key,
  store_id uuid not null references public.ws_stores(id),
  warehouse_id uuid not null references public.ws_warehouses(id),
  actor_id uuid not null references public.ws_users(id),
  object_count integer not null,
  product_count integer not null,
  movement_count integer not null,
  created_at timestamptz not null default now(),
  unique (warehouse_id)
);
alter table public.ws_demo_import_audit enable row level security;
revoke all on public.ws_demo_import_audit from public, anon, authenticated;

create function public.ws_demo_import_rpc(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  access jsonb;
  actor_id uuid;
  target public.ws_warehouses%rowtype;
  store_data public.ws_store_data%rowtype;
  warehouse_data public.ws_warehouse_data%rowtype;
  imported jsonb := data->'state';
begin
  if action is distinct from 'import' then raise exception 'invalid action' using errcode = 'P0001'; end if;
  access := public.ws_warehouse_rpc('read', data);
  if not coalesce(access->>'role' in ('system_admin', 'owner', 'manager'), false)
     or data->>'role' is distinct from access->>'role' then
    raise exception 'forbidden' using errcode = 'P0001';
  end if;
  select user_id into strict actor_id from public.ws_sessions
    where token_hash = data->>'session_hash' and csrf_hash = data->>'csrf_hash' and expires_at > now();
  select * into strict target from public.ws_warehouses where id = (data->>'warehouse_id')::uuid;
  select * into strict store_data from public.ws_store_data where store_id = target.store_id for update;
  select * into strict warehouse_data from public.ws_warehouse_data where warehouse_id = target.id for update;
  if store_data.revision is distinct from (data->>'revision')::bigint then
    return jsonb_build_object('error', 'stale');
  end if;
  if store_data.catalog <> '[]'::jsonb
     or warehouse_data.state <> jsonb_build_object('name', left(target.name, 20), 'width', 8, 'depth', 8,
       'gridVersion', 3, 'objects', '[]'::jsonb, 'movements', '[]'::jsonb)
     or exists (select 1 from public.ws_demo_import_audit where warehouse_id = target.id) then
    return jsonb_build_object('error', 'not_empty');
  end if;
  if jsonb_typeof(imported->'objects') is distinct from 'array'
     or jsonb_typeof(imported->'catalog') is distinct from 'array'
     or jsonb_typeof(imported->'movements') is distinct from 'array' then
    raise exception 'invalid import' using errcode = 'P0001';
  end if;
  update public.ws_store_data set revision = revision + 1, catalog = imported->'catalog'
    where store_id = target.store_id returning * into store_data;
  update public.ws_warehouse_data set state = imported - 'catalog'
    where warehouse_id = target.id returning * into warehouse_data;
  insert into public.ws_demo_import_audit (store_id, warehouse_id, actor_id, object_count, product_count, movement_count)
  values (target.store_id, target.id, actor_id, jsonb_array_length(imported->'objects'),
    jsonb_array_length(imported->'catalog'), jsonb_array_length(imported->'movements'));
  return jsonb_build_object('role', access->>'role', 'revision', store_data.revision,
    'state', warehouse_data.state || jsonb_build_object('catalog', store_data.catalog));
end;
$$;
revoke all on function public.ws_demo_import_rpc(text, jsonb) from public, anon, authenticated;
grant execute on function public.ws_demo_import_rpc(text, jsonb) to service_role;

commit;
