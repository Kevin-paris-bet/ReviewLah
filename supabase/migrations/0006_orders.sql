-- 0006 — Orders placed on the public site and paid online (Stripe Checkout).
-- Idempotent: safe to run again.
--
-- Flow: the site posts the order (POST /api/orders) -> a "pending" row is stored and a Checkout page
-- opened -> the provider confirms the payment by webhook -> order_fulfill() creates the customer
-- (or reuses the one with the same email), one location, its plates, and marks the order "paid".
-- The admin then programs the plates (addresses shown in /admin/orders) and marks the order shipped.

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'pending' check (status in ('pending', 'paid', 'shipped', 'canceled')),
  plan text not null check (plan in ('basic', 'month', 'year')),
  quantity integer not null check (quantity between 1 and 50),
  email text not null check (length(email) between 3 and 254),
  contact_name text check (contact_name is null or length(contact_name) <= 100),
  phone text check (phone is null or length(phone) <= 30),
  business_name text not null check (length(business_name) between 1 and 100),
  business_address text check (business_address is null or length(business_address) <= 300),
  review_link text check (review_link is null or length(review_link) <= 600),
  review_url text not null check (length(review_url) <= 600),
  other_locations text check (other_locations is null or length(other_locations) <= 3000),
  provider text not null default 'stripe',
  provider_checkout_id text,
  provider_customer_id text,
  provider_subscription_id text,
  provider_payment_id text,
  amount_cents integer,
  currency text not null default 'MYR',
  shipping jsonb,
  company_id uuid references public.companies (id) on delete set null,
  business_id uuid references public.businesses (id) on delete set null,
  plate_codes text[] not null default '{}',
  tracking text check (tracking is null or length(tracking) <= 200),
  admin_note text check (admin_note is null or length(admin_note) <= 2000),
  paid_at timestamptz,
  shipped_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists orders_checkout_idx on public.orders (provider, provider_checkout_id) where provider_checkout_id is not null;
create index if not exists orders_status_idx on public.orders (status, created_at desc);

alter table public.orders enable row level security;
revoke all on public.orders from anon;
revoke all on public.orders from authenticated;
grant select on public.orders to authenticated;
grant all on public.orders to service_role;

-- Only admins read orders through the API; every write goes through the service role or the
-- admin functions below.
drop policy if exists orders_admin_select on public.orders;
create policy orders_admin_select on public.orders for select using (public.is_admin());

-- Creates the customer (or reuses the company with the same owner email), one location and its
-- plates for a paid order. Idempotent: a second call for the same order changes nothing and returns
-- what the first one created, with "first": false.
create or replace function public.order_fulfill(
  p_order_id uuid,
  p_checkout_id text,
  p_customer_id text,
  p_subscription_id text,
  p_payment_id text,
  p_amount_cents integer,
  p_currency text,
  p_shipping jsonb,
  p_phone text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_order public.orders;
  v_email text;
  v_company uuid;
  v_owner uuid;
  v_business uuid;
  v_code text;
  v_codes text[] := '{}';
  v_existing boolean := false;
  v_phone text := nullif(left(trim(coalesce(p_phone, '')), 30), '');
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if v_order.id is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if v_order.status <> 'pending' then
    return jsonb_build_object('first', false, 'order_id', v_order.id, 'status', v_order.status,
      'company_id', v_order.company_id, 'business_id', v_order.business_id, 'plate_codes', to_jsonb(v_order.plate_codes),
      'plan', v_order.plan);
  end if;

  v_email := lower(trim(v_order.email));
  select id into v_company from public.companies where lower(owner_email) = v_email order by created_at limit 1;
  v_existing := v_company is not null;
  if v_company is null then
    select id into v_owner from auth.users where lower(email) = v_email limit 1;
    insert into public.companies (name, owner_email, owner_id, contact_name, phone)
    values (v_order.business_name, v_email, v_owner, v_order.contact_name, coalesce(v_phone, v_order.phone))
    returning id into v_company;
  end if;

  insert into public.businesses (company_id, name, address, review_url, slug)
  values (v_company, v_order.business_name, nullif(left(coalesce(v_order.business_address, ''), 200), ''),
          v_order.review_url, public.make_slug(v_order.business_name))
  returning id into v_business;

  for i in 1..v_order.quantity loop
    v_code := public.make_plate_code();
    insert into public.plates (code, business_id, business_name, destination_url, owner_email, owner_id)
    values (v_code, v_business, v_order.business_name, v_order.review_url, v_email,
            (select owner_id from public.companies where id = v_company));
    v_codes := v_codes || v_code;
  end loop;

  update public.orders set
    status = 'paid',
    provider_checkout_id = coalesce(provider_checkout_id, nullif(p_checkout_id, '')),
    provider_customer_id = coalesce(nullif(p_customer_id, ''), provider_customer_id),
    provider_subscription_id = coalesce(nullif(p_subscription_id, ''), provider_subscription_id),
    provider_payment_id = coalesce(nullif(p_payment_id, ''), provider_payment_id),
    amount_cents = coalesce(p_amount_cents, amount_cents),
    currency = upper(coalesce(nullif(p_currency, ''), currency)),
    shipping = coalesce(p_shipping, shipping),
    phone = coalesce(phone, v_phone),
    company_id = v_company,
    business_id = v_business,
    plate_codes = v_codes,
    paid_at = now(),
    updated_at = now()
  where id = v_order.id;

  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (null, 'order.paid', 'business', v_business,
          jsonb_build_object('order_id', v_order.id, 'plan', v_order.plan, 'quantity', v_order.quantity,
                             'plates', to_jsonb(v_codes), 'existing_customer', v_existing));

  return jsonb_build_object('first', true, 'order_id', v_order.id, 'status', 'paid',
    'company_id', v_company, 'business_id', v_business, 'plate_codes', to_jsonb(v_codes),
    'plan', v_order.plan, 'existing_customer', v_existing);
end;
$$;
revoke all on function public.order_fulfill(uuid, text, text, text, text, integer, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.order_fulfill(uuid, text, text, text, text, integer, text, jsonb, text) to service_role;

-- Admin: mark an order shipped (with an optional tracking number), or back to "paid".
create or replace function public.admin_order_set_shipped(p_order_id uuid, p_shipped boolean, p_tracking text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  update public.orders set
    status = case when p_shipped then 'shipped' else 'paid' end,
    shipped_at = case when p_shipped then coalesce(shipped_at, now()) else null end,
    tracking = case when p_shipped then nullif(left(trim(coalesce(p_tracking, '')), 200), '') else tracking end,
    updated_at = now()
  where id = p_order_id and status in ('paid', 'shipped');
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), case when p_shipped then 'order.shipped' else 'order.unshipped' end, 'order', p_order_id,
          jsonb_build_object('tracking', p_tracking));
end;
$$;
revoke all on function public.admin_order_set_shipped(uuid, boolean, text) from public, anon;
grant execute on function public.admin_order_set_shipped(uuid, boolean, text) to authenticated;

-- Unpaid orders older than 7 days are removed by the daily maintenance.
create or replace function public.orders_cleanup() returns integer
language sql security definer set search_path = public as $$
  with gone as (
    delete from public.orders where status = 'pending' and created_at < now() - interval '7 days' returning 1
  ) select count(*)::integer from gone;
$$;
revoke all on function public.orders_cleanup() from public, anon, authenticated;
grant execute on function public.orders_cleanup() to service_role;
