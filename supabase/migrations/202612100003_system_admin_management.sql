create table public.ws_system_admin_audit (
  id bigint generated always as identity primary key,
  actor_id uuid not null references public.ws_users(id),
  target_id uuid not null references public.ws_users(id),
  enabled boolean not null,
  created_at timestamptz not null default now()
);
alter table public.ws_system_admin_audit enable row level security;
revoke all on public.ws_system_admin_audit from public, anon, authenticated;

create function public.ws_admin_rpc(action text, data jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  actor public.ws_users%rowtype;
  target public.ws_users%rowtype;
  result jsonb;
  enabled boolean;
begin
  if action is null or action not in ('list', 'set') then raise exception 'invalid action' using errcode = 'P0001'; end if;
  if action = 'set' then
    perform pg_advisory_xact_lock(4996269000053910852::bigint);
  end if;
  select u.* into actor from public.ws_sessions s join public.ws_users u on u.id = s.user_id
  where s.token_hash = data->>'session_hash' and s.csrf_hash = data->>'csrf_hash' and s.expires_at > now()
  for share of s, u;
  if not found or not actor.system_admin then raise exception 'forbidden' using errcode = 'P0001'; end if;

  if action = 'list' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'name', display_name, 'lineSubject', line_subject,
      'systemAdmin', system_admin, 'isSelf', id = actor.id
    ) order by display_name, id), '[]'::jsonb) into result from public.ws_users;
    return result;
  end if;
  if jsonb_typeof(data->'enabled') is distinct from 'boolean' or
     jsonb_typeof(data->'expected_admin') is distinct from 'boolean' then
    raise exception 'invalid input' using errcode = 'P0001';
  end if;
  select * into target from public.ws_users where id = (data->>'user_id')::uuid for update;
  if not found or target.id = actor.id then raise exception 'forbidden' using errcode = 'P0001'; end if;
  enabled := (data->>'enabled')::boolean;
  if target.system_admin <> (data->>'expected_admin')::boolean then return jsonb_build_object('error', 'stale'); end if;
  if target.system_admin = enabled then raise exception 'invalid input' using errcode = 'P0001'; end if;
  if not enabled and (select count(*) from public.ws_users where system_admin) <= 1 then
    return jsonb_build_object('error', 'last_admin');
  end if;
  update public.ws_users set system_admin = enabled where id = target.id;
  insert into public.ws_system_admin_audit (actor_id, target_id, enabled) values (actor.id, target.id, enabled);
  return '{}'::jsonb;
end;
$$;
revoke all on function public.ws_admin_rpc(text, jsonb) from public, anon, authenticated;
grant execute on function public.ws_admin_rpc(text, jsonb) to service_role;
