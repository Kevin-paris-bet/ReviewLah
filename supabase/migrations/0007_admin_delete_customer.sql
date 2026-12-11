-- 0007 — Delete a customer (test accounts, mistakes) from /admin. Idempotent: safe to run again.
--
-- admin_delete_customer(company, typed name): removes the customer, its locations, plates and
-- their scans, link pages, Google data and plan history, in one transaction. Orders, payments,
-- support requests and emails stay for the records (their link to the customer becomes empty).
-- Refused while a location still has a paid Pro subscription at the payment provider: end it
-- first, so nobody keeps being charged for a customer that no longer exists.
-- The customer's login (auth user) is not deleted: it simply has no data any more.

create or replace function public.admin_delete_customer(p_company_id uuid, p_confirm text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_locations integer;
  v_plates integer;
  v_scans bigint;
begin
  if not public.is_admin() then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select name into v_name from public.companies where id = p_company_id;
  if v_name is null then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  if lower(btrim(coalesce(p_confirm, ''))) <> lower(btrim(v_name)) then
    raise exception 'confirm_mismatch' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.subscriptions s
      join public.businesses b on b.id = s.business_id
     where b.company_id = p_company_id
       and s.status in ('trialing', 'active', 'past_due')
       and s.provider <> 'manual'
  ) then
    raise exception 'has_paid_subscription' using errcode = 'P0001';
  end if;

  select count(*) into v_locations from public.businesses where company_id = p_company_id;
  select count(*), coalesce(sum(p.total_scans), 0) into v_plates, v_scans
    from public.plates p join public.businesses b on b.id = p.business_id
   where b.company_id = p_company_id;

  -- Plates first (their scans follow), then the locations (plans, link pages and Google data
  -- follow), then the customer (its Google connection follows).
  delete from public.plates p using public.businesses b
   where b.id = p.business_id and b.company_id = p_company_id;
  delete from public.businesses where company_id = p_company_id;
  delete from public.companies where id = p_company_id;

  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'company.deleted', 'company', p_company_id,
          jsonb_build_object('name', v_name, 'locations', v_locations, 'plates', v_plates, 'scans', v_scans));
  return jsonb_build_object('name', v_name, 'locations', v_locations, 'plates', v_plates, 'scans', v_scans);
end;
$$;
revoke all on function public.admin_delete_customer(uuid, text) from public, anon;
grant execute on function public.admin_delete_customer(uuid, text) to authenticated;
