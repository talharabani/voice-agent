-- ============================================================
-- 5-Digit Numeric Clinic-Unique Appointment Reference Numbers
-- Preserves legacy APT-YYYY-NNNNN codes in legacy_reference_code
-- without losing or corrupting any existing historical records.
-- Run in Supabase SQL Editor after 011_doctor_profiles_and_fees.sql.
-- Safe and idempotent to re-run.
-- ============================================================

-- 1. Preserve historical long reference codes safely
alter table public.appointments
  add column if not exists legacy_reference_code text;

-- 2. Drop old global index so each clinic has its own full 5-digit namespace (10000-99999)
drop index if exists public.appointments_reference_code_idx;

-- 3. Helper function to generate a unique 5-digit numeric reference code within a clinic (user_id)
create or replace function public.generate_clinic_five_digit_ref(p_user_id uuid)
returns text
language plpgsql
as $$
declare
  candidate text;
  attempt int := 0;
  fallback_num int;
begin
  loop
    attempt := attempt + 1;
    candidate := (floor(10000 + random() * 90000))::int::text;
    if not exists (
      select 1
      from public.appointments
      where user_id = p_user_id
        and reference_code = candidate
    ) then
      return candidate;
    end if;
    exit when attempt >= 60;
  end loop;

  -- Deterministic fallback scan if random attempts collided in a very busy clinic
  for fallback_num in 10000..99999 loop
    candidate := fallback_num::text;
    if not exists (
      select 1
      from public.appointments
      where user_id = p_user_id
        and reference_code = candidate
    ) then
      return candidate;
    end if;
  end loop;

  raise exception 'No available 5-digit reference codes remaining for clinic %', p_user_id;
end;
$$;

-- 4. Update BEFORE INSERT trigger to assign a clinic-unique 5-digit numeric code
create or replace function public.assign_appointment_reference_code()
returns trigger
language plpgsql
as $$
begin
  if new.reference_code is null or btrim(new.reference_code) !~ '^[0-9]{5}$' then
    if new.reference_code is not null and btrim(new.reference_code) <> '' and new.legacy_reference_code is null then
      new.legacy_reference_code := upper(btrim(new.reference_code));
    end if;
    new.reference_code := public.generate_clinic_five_digit_ref(new.user_id);
  else
    new.reference_code := btrim(new.reference_code);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_appointments_assign_ref_code on public.appointments;
create trigger trg_appointments_assign_ref_code
  before insert on public.appointments
  for each row
  execute function public.assign_appointment_reference_code();

-- 5. Safely migrate any existing appointments with null or legacy (non-5-digit) reference codes
do $$
declare
  rec record;
  new_code text;
begin
  for rec in
    select id, user_id, reference_code
    from public.appointments
    where reference_code is null
       or btrim(reference_code) !~ '^[0-9]{5}$'
    order by created_at asc
  loop
    new_code := public.generate_clinic_five_digit_ref(rec.user_id);
    update public.appointments
    set legacy_reference_code = coalesce(
          legacy_reference_code,
          case
            when rec.reference_code is not null and btrim(rec.reference_code) <> ''
            then upper(btrim(rec.reference_code))
            else null
          end
        ),
        reference_code = new_code
    where id = rec.id;
  end loop;
end $$;

-- 6. Enforce per-clinic uniqueness on 5-digit reference_code and index legacy_reference_code
create unique index if not exists appointments_user_reference_code_idx
  on public.appointments(user_id, reference_code)
  where reference_code is not null;

create index if not exists appointments_user_legacy_ref_idx
  on public.appointments(user_id, legacy_reference_code)
  where legacy_reference_code is not null;
