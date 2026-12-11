begin;
set local lock_timeout = '10s';
lock table public.ws_store_data, public.ws_warehouse_data in share row exclusive mode;
do $$
begin
  if to_regclass('public.ws_sale_cost_snapshots') is null
     or to_regprocedure('public.ws_warehouse_rpc_v1(text,jsonb)') is null
     or to_regprocedure('public.ws_demo_import_rpc_v1(text,jsonb)') is null then
    raise exception 'sale snapshot migration is not installed';
  end if;
end;
$$;
drop trigger ws_warehouse_maintenance_store on public.ws_store_data;
drop trigger ws_warehouse_maintenance_data on public.ws_warehouse_data;
drop function public.ws_warehouse_maintenance_guard();
commit;
