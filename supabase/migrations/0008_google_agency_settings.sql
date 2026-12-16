-- 0008 — Google listings managed by ReviewLah, and admin settings. Idempotent: safe to run again.
--
-- 1. A customer's Pro location can be linked to a listing through ReviewLah's own Google
--    connection (the customer only approves ReviewLah as a manager of the listing on Google).
--    The reviews, alerts and monthly figures still belong to the customer: alerts go to the
--    customer, never to ReviewLah, and a customer only ever sees its own locations.
-- 2. app_settings: small admin-only settings (the Telegram chat that receives admin alerts).

-- A connection can lend its access to other customers' locations only when it belongs to a
-- customer account owned by an admin (ReviewLah's own account).
create or replace function public.google_is_agency_connection(p_connection_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.google_connections g
      join public.companies c on c.id = g.company_id
      join public.admins a on a.user_id = c.owner_id
     where g.id = p_connection_id and g.status = 'active'
  );
$$;
revoke all on function public.google_is_agency_connection(uuid) from public, anon;
grant execute on function public.google_is_agency_connection(uuid) to authenticated, service_role;

-- Links a listing found with ReviewLah's connection to a customer's location (server side,
-- after the app checked that the caller is an admin and found the listing at Google).
create or replace function public.google_link_location_agency(
  p_business_id uuid, p_connection_id uuid, p_account_name text, p_location_name text, p_title text, p_address text, p_place_id text
) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_existing public.google_locations;
begin
  if not public.google_is_agency_connection(p_connection_id) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.businesses where id = p_business_id) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if p_account_name !~ '^accounts/[0-9A-Za-z_-]+$' or p_location_name !~ '^locations/[0-9A-Za-z_-]+$' then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  select * into v_existing from public.google_locations where business_id = p_business_id;
  if v_existing.business_id is not null
     and (v_existing.account_name <> p_account_name or v_existing.location_name <> p_location_name) then
    delete from public.google_reviews where business_id = p_business_id;
  end if;
  delete from public.google_reviews r using public.google_locations l
   where l.account_name = p_account_name and l.location_name = p_location_name
     and l.business_id <> p_business_id and r.business_id = l.business_id;
  delete from public.google_locations
   where account_name = p_account_name and location_name = p_location_name and business_id <> p_business_id;
  insert into public.google_locations (business_id, connection_id, account_name, location_name, title, address, place_id)
  values (p_business_id, p_connection_id, p_account_name, p_location_name, left(p_title, 200), left(p_address, 300), left(p_place_id, 200))
  on conflict (business_id) do update
    set connection_id = excluded.connection_id, account_name = excluded.account_name,
        location_name = excluded.location_name, title = excluded.title, address = excluded.address,
        place_id = excluded.place_id, sync_error = null, linked_at = now(),
        last_synced_at = case when public.google_locations.account_name = excluded.account_name
                               and public.google_locations.location_name = excluded.location_name
                              then public.google_locations.last_synced_at end;
  insert into public.audit_log (action, entity, entity_id, detail)
  values ('google.linked_by_reviewlah', 'business', p_business_id, jsonb_build_object('title', p_title));
end;
$$;
revoke all on function public.google_link_location_agency(uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.google_link_location_agency(uuid, uuid, text, text, text, text, text) to service_role;

-- Sync targets: each location now carries its own customer (for alerts), and asking for one
-- customer also returns its locations linked through ReviewLah's connection.
create or replace function public.google_sync_targets(p_company_id uuid default null) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(t.target order by t.connected_at), '[]'::jsonb)
    from (
      select g.connected_at, jsonb_build_object(
        'connection_id', g.id, 'company_id', g.company_id,
        'refresh_token_enc', g.refresh_token_enc, 'access_token_enc', g.access_token_enc,
        'access_token_expires_at', g.access_token_expires_at,
        'owner_email', c.owner_email, 'email_review_alerts', c.email_review_alerts,
        'locations', coalesce((
          select jsonb_agg(jsonb_build_object(
            'business_id', l.business_id, 'business_name', b.name, 'account_name', l.account_name,
            'location_name', l.location_name, 'last_synced_at', l.last_synced_at,
            'company_id', bc.id, 'owner_email', bc.owner_email, 'email_review_alerts', bc.email_review_alerts)
            order by l.last_synced_at nulls first)
            from public.google_locations l
            join public.businesses b on b.id = l.business_id
            join public.companies bc on bc.id = b.company_id
           where l.connection_id = g.id and public.business_is_pro(l.business_id)
             and (p_company_id is null or b.company_id = p_company_id)), '[]'::jsonb)
      ) as target
        from public.google_connections g
        join public.companies c on c.id = g.company_id
       where g.status = 'active'
         and (p_company_id is null or g.company_id = p_company_id or exists (
               select 1 from public.google_locations l join public.businesses b on b.id = l.business_id
                where l.connection_id = g.id and b.company_id = p_company_id))
    ) t;
$$;
revoke all on function public.google_sync_targets(uuid) from public, anon, authenticated;
grant execute on function public.google_sync_targets(uuid) to service_role;

-- google_status: each linked location says whether ReviewLah manages it.
create or replace function public.google_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'connections', coalesce((
      select jsonb_agg(jsonb_build_object(
        'company_id', c.id, 'status', g.status, 'account_label', g.account_label,
        'connected_at', g.connected_at, 'last_error', g.last_error) order by g.connected_at)
        from public.companies c
        join public.google_connections g on g.company_id = c.id
       where c.owner_id = auth.uid()), '[]'::jsonb),
    'locations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'business_id', l.business_id, 'title', l.title, 'address', l.address,
        'account_name', l.account_name, 'location_name', l.location_name,
        'average_rating', l.average_rating, 'total_review_count', l.total_review_count,
        'last_synced_at', l.last_synced_at, 'sync_error', l.sync_error, 'linked_at', l.linked_at,
        'managed', g.company_id <> b.company_id) order by l.linked_at)
        from public.google_locations l
        join public.businesses b on b.id = l.business_id
        join public.companies c on c.id = b.company_id
        join public.google_connections g on g.id = l.connection_id
       where c.owner_id = auth.uid()), '[]'::jsonb)
  );
$$;
revoke all on function public.google_status() from public, anon;
grant execute on function public.google_status() to authenticated;

-- Admin-only settings.
create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;
grant select, insert, update, delete on public.app_settings to service_role;
