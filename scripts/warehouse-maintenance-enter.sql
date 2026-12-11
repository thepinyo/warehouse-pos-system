begin;
set local lock_timeout = '10s';
lock table public.ws_store_data, public.ws_warehouse_data in share row exclusive mode;

create function public.ws_warehouse_maintenance_guard() returns trigger
language plpgsql set search_path = pg_catalog
as $$
begin
  raise exception 'warehouse maintenance in progress' using errcode = 'P0001';
end;
$$;
revoke all on function public.ws_warehouse_maintenance_guard() from public, anon, authenticated, service_role;

create trigger ws_warehouse_maintenance_store
before insert or update or delete or truncate on public.ws_store_data
for each statement execute function public.ws_warehouse_maintenance_guard();
create trigger ws_warehouse_maintenance_data
before insert or update or delete or truncate on public.ws_warehouse_data
for each statement execute function public.ws_warehouse_maintenance_guard();
commit;
