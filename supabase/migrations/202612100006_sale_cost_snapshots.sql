begin;

create table public.ws_sale_cost_snapshots (
  warehouse_id uuid not null references public.ws_warehouses(id) on delete cascade,
  movement_id text not null,
  product_id text not null,
  quantity bigint not null check (quantity between 1 and 999999999),
  sale_unit_cents bigint not null check (sale_unit_cents between 0 and 99999999999),
  movement_timestamp text not null,
  cost_unit_cents bigint not null check (cost_unit_cents between 0 and 99999999999),
  primary key (warehouse_id, movement_id)
);
alter table public.ws_sale_cost_snapshots enable row level security;
revoke all on public.ws_sale_cost_snapshots from public, anon, authenticated, service_role;

-- A snapshot must never be embedded in the legacy movement payload.
alter table public.ws_warehouse_data add constraint ws_no_embedded_sale_cost
  check (not jsonb_path_exists(state, '$.movements[*].unitCostCents'));

alter function public.ws_warehouse_rpc(text, jsonb) rename to ws_warehouse_rpc_v1;
revoke all on function public.ws_warehouse_rpc_v1(text, jsonb) from public, anon, authenticated, service_role;

create function public.ws_warehouse_rpc(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  access jsonb;
  result jsonb;
  previous_state jsonb;
  proposed_state jsonb := data->'state';
  previous_movements jsonb;
  proposed_movements jsonb;
  movement jsonb;
  old_box jsonb;
  expected_box jsonb;
  expected_objects jsonb;
  product jsonb;
  stock_entry jsonb;
  store_data public.ws_store_data%rowtype;
  target public.ws_warehouses%rowtype;
  movement_count integer;
  before_quantity bigint;
  sale_quantity bigint;
  after_quantity bigint;
  costs jsonb;
begin
  if action = 'commit' and data->'api_generation' is distinct from '2'::jsonb then
    raise exception 'outdated warehouse API' using errcode = 'P0001';
  end if;
  if action = 'summary' then
    access := public.ws_warehouse_rpc_v1('read', data);
    select * into strict target from public.ws_warehouses where id = (data->>'warehouse_id')::uuid;
    perform 1 from public.ws_store_data where store_id = target.store_id for share;
    access := public.ws_warehouse_rpc_v1('read', data);
    if access->>'role' in ('system_admin', 'owner', 'manager') then
      select coalesce(jsonb_object_agg(snapshot.movement_id, snapshot.cost_unit_cents), '{}'::jsonb)
        into costs
      from public.ws_sale_cost_snapshots snapshot
      where snapshot.warehouse_id = target.id and exists (
        select 1 from jsonb_array_elements(access->'state'->'movements') entry
        where entry->>'id' = snapshot.movement_id and entry->>'type' = 'sale'
          and entry->>'productId' = snapshot.product_id
          and entry->>'quantity' = snapshot.quantity::text
          and entry->>'unitCents' = snapshot.sale_unit_cents::text
          and entry->>'timestamp' = snapshot.movement_timestamp
      );
      return access || jsonb_build_object('unitCosts', costs);
    end if;
    return access;
  end if;

  if action is distinct from 'commit' or data->>'operation' is distinct from 'sale' then
    return public.ws_warehouse_rpc_v1(action, data);
  end if;

  access := public.ws_warehouse_rpc_v1('read', data);
  select * into strict target from public.ws_warehouses where id = (data->>'warehouse_id')::uuid;
  select * into strict store_data from public.ws_store_data where store_id = target.store_id for update;
  if store_data.revision is distinct from (data->>'revision')::bigint then
    return jsonb_build_object('conflict', true);
  end if;
  access := public.ws_warehouse_rpc_v1('read', data);
  previous_state := access->'state';
  previous_movements := previous_state->'movements';
  proposed_movements := proposed_state->'movements';
  if jsonb_typeof(previous_movements) is distinct from 'array'
     or jsonb_typeof(proposed_movements) is distinct from 'array'
     or jsonb_typeof(proposed_state->'objects') is distinct from 'array' then
    raise exception 'invalid sale state' using errcode = 'P0001';
  end if;
  movement_count := jsonb_array_length(proposed_movements);
  if movement_count <> jsonb_array_length(previous_movements) + 1
     or proposed_movements - (movement_count - 1) <> previous_movements
     or proposed_state - 'objects' - 'movements' - 'catalog' <> previous_state - 'objects' - 'movements' - 'catalog' then
    raise exception 'invalid sale history' using errcode = 'P0001';
  end if;
  movement := proposed_movements->(movement_count - 1);
  if movement->>'type' is distinct from 'sale'
     or coalesce(movement->>'id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or coalesce(movement->>'quantity', '') !~ '^[0-9]{1,9}$'
     or coalesce(movement->>'unitCents', '') !~ '^[0-9]{1,11}$'
     or coalesce(movement->>'before', '') !~ '^[0-9]{1,9}$'
     or coalesce(movement->>'after', '') !~ '^[0-9]{1,9}$'
     or coalesce(movement->>'timestamp', '') = ''
     or exists (select 1 from jsonb_array_elements(previous_movements) entry where entry->>'id' = movement->>'id') then
    raise exception 'invalid sale movement' using errcode = 'P0001';
  end if;
  sale_quantity := (movement->>'quantity')::bigint;
  before_quantity := (movement->>'before')::bigint;
  after_quantity := (movement->>'after')::bigint;
  if sale_quantity < 1 or after_quantity <> before_quantity - sale_quantity then
    raise exception 'invalid sale quantity' using errcode = 'P0001';
  end if;
  select item into old_box from jsonb_array_elements(previous_state->'objects') item
    where item->>'id' = movement->>'boxId' and item->>'type' = 'product' and item->>'style' = 'boxes';
  select item into product from jsonb_array_elements(store_data.catalog) item where item->>'id' = movement->>'productId';
  if old_box is null or product is null
     or not coalesce(old_box->'productIds' ? (movement->>'productId'), false)
     or coalesce(product->>'costCents', '') !~ '^[0-9]{1,11}$'
     or jsonb_typeof(old_box->'stock') is distinct from 'array' then
    raise exception 'invalid sale product' using errcode = 'P0001';
  end if;
  select item into stock_entry from jsonb_array_elements(old_box->'stock') item where item->>'productId' = movement->>'productId';
  if stock_entry is null or stock_entry->>'quantity' is distinct from before_quantity::text then
    raise exception 'invalid sale stock' using errcode = 'P0001';
  end if;
  expected_box := jsonb_set(old_box, '{stock}',
    coalesce((select jsonb_agg(item order by ordinal) from jsonb_array_elements(old_box->'stock') with ordinality as rows(item, ordinal)
      where item->>'productId' <> movement->>'productId'), '[]'::jsonb)
      || jsonb_build_array(jsonb_build_object('productId', movement->>'productId', 'quantity', after_quantity)));
  select jsonb_agg(case when item->>'id' = movement->>'boxId' then expected_box else item end order by ordinal)
    into expected_objects from jsonb_array_elements(previous_state->'objects') with ordinality as rows(item, ordinal);
  if proposed_state->'objects' <> expected_objects then
    raise exception 'invalid sale stock update' using errcode = 'P0001';
  end if;

  result := public.ws_warehouse_rpc_v1('commit', data);
  if result ? 'conflict' then return result; end if;
  insert into public.ws_sale_cost_snapshots
    (warehouse_id, movement_id, product_id, quantity, sale_unit_cents, movement_timestamp, cost_unit_cents)
  values (target.id, movement->>'id', movement->>'productId', sale_quantity,
    (movement->>'unitCents')::bigint, movement->>'timestamp', (product->>'costCents')::bigint);
  return result;
end;
$$;
revoke all on function public.ws_warehouse_rpc(text, jsonb) from public, anon, authenticated;
grant execute on function public.ws_warehouse_rpc(text, jsonb) to service_role;

alter function public.ws_demo_import_rpc(text, jsonb) rename to ws_demo_import_rpc_v1;
revoke all on function public.ws_demo_import_rpc_v1(text, jsonb) from public, anon, authenticated, service_role;

create function public.ws_demo_import_rpc(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if data->'api_generation' is distinct from '2'::jsonb then
    raise exception 'outdated warehouse API' using errcode = 'P0001';
  end if;
  return public.ws_demo_import_rpc_v1(action, data);
end;
$$;
revoke all on function public.ws_demo_import_rpc(text, jsonb) from public, anon, authenticated;
grant execute on function public.ws_demo_import_rpc(text, jsonb) to service_role;

commit;
