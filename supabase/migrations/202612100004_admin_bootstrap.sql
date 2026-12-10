begin;

select pg_advisory_xact_lock(4996269000053910852::bigint);
lock table public.ws_users in share row exclusive mode;

create table public.ws_admin_bootstrap (
  singleton boolean primary key default true check (singleton),
  completed boolean not null,
  legacy_review_required boolean not null default false,
  check (not legacy_review_required or completed)
);
alter table public.ws_admin_bootstrap enable row level security;
revoke all on public.ws_admin_bootstrap from public, anon, authenticated;

insert into public.ws_admin_bootstrap (singleton, completed, legacy_review_required)
select true, exists(select 1 from public.ws_users) or exists(select 1 from public.ws_system_admin_audit where enabled),
  exists(select 1 from public.ws_users)
    and not exists(select 1 from public.ws_users where system_admin)
    and not exists(select 1 from public.ws_system_admin_audit where enabled);

create function public.ws_seal_admin_bootstrap() returns trigger
language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if new.system_admin and (tg_op = 'INSERT' or not old.system_admin) then
    perform pg_advisory_xact_lock(4996269000053910852::bigint);
    update public.ws_admin_bootstrap set completed = true, legacy_review_required = false where singleton;
  end if;
  return new;
end;
$$;
revoke all on function public.ws_seal_admin_bootstrap() from public, anon, authenticated;
create trigger ws_seal_admin_bootstrap
  before insert or update of system_admin on public.ws_users
  for each row execute function public.ws_seal_admin_bootstrap();

create function public.ws_bootstrap_rpc(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  done boolean;
  promoted_id uuid;
begin
  if action is distinct from 'session' then raise exception 'invalid action' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(4996269000053910852::bigint);
  select completed into strict done from public.ws_admin_bootstrap where singleton for update;
  perform public.ws_account_rpc('session_create', data);
  if not done then
    if exists(select 1 from public.ws_users where system_admin) then
      update public.ws_admin_bootstrap set completed = true where singleton;
    else
      update public.ws_users set system_admin = true where line_subject = data->>'subject'
        returning id into promoted_id;
      if not found then raise exception 'bootstrap identity missing' using errcode = 'P0001'; end if;
      insert into public.ws_system_admin_audit (actor_id, target_id, enabled)
        values (promoted_id, promoted_id, true);
    end if;
  end if;
  return '{}'::jsonb;
end;
$$;
revoke all on function public.ws_bootstrap_rpc(text, jsonb) from public, anon, authenticated;
grant execute on function public.ws_bootstrap_rpc(text, jsonb) to service_role;

commit;
