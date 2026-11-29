-- ============================================================
-- Complete Doctor Profiles, Clinic-Defined Consultation Fees,
-- Structured Availability, Booking Rules & Smart Intake Fields
-- Run in Supabase SQL Editor after 010_whatsapp_post_call_and_source.sql.
-- Safe and idempotent to re-run.
-- ============================================================

-- 1. Extend public.doctors with complete profile, fee, availability, and booking-rule fields
alter table public.doctors
  add column if not exists title text not null default '',
  add column if not exists additional_specialties text[] not null default '{}',
  add column if not exists certifications text not null default '',
  add column if not exists fee_currency text not null default 'PKR',
  add column if not exists initial_consultation_fee numeric(10, 2),
  add column if not exists followup_fee numeric(10, 2),
  add column if not exists online_consultation_fee numeric(10, 2),
  add column if not exists services_offered jsonb not null default '[]'::jsonb,
  add column if not exists working_days text[] not null default '{}',
  add column if not exists start_time text not null default '',
  add column if not exists end_time text not null default '',
  add column if not exists break_times text not null default '',
  add column if not exists supports_in_person boolean not null default true,
  add column if not exists supports_online boolean not null default false,
  add column if not exists max_appointments_per_slot integer not null default 1,
  add column if not exists followup_rules text not null default '',
  add column if not exists cancellation_policy text not null default '',
  add column if not exists booking_restrictions text not null default '';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'doctors_max_appointments_per_slot_check'
  ) then
    alter table public.doctors
      add constraint doctors_max_appointments_per_slot_check
      check (max_appointments_per_slot between 1 and 20);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'doctors_initial_fee_nonneg_check'
  ) then
    alter table public.doctors
      add constraint doctors_initial_fee_nonneg_check
      check (initial_consultation_fee is null or initial_consultation_fee >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'doctors_followup_fee_nonneg_check'
  ) then
    alter table public.doctors
      add constraint doctors_followup_fee_nonneg_check
      check (followup_fee is null or followup_fee >= 0);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'doctors_online_fee_nonneg_check'
  ) then
    alter table public.doctors
      add constraint doctors_online_fee_nonneg_check
      check (online_consultation_fee is null or online_consultation_fee >= 0);
  end if;
end $$;

-- Backfill initial_consultation_fee when a legacy consultation_fee string contains a clean amount
update public.doctors
set initial_consultation_fee = nullif(regexp_replace(consultation_fee, '[^0-9.]', '', 'g'), '')::numeric
where initial_consultation_fee is null
  and consultation_fee is not null
  and btrim(consultation_fee) <> ''
  and regexp_replace(consultation_fee, '[^0-9.]', '', 'g') ~ '^[0-9]+(\.[0-9]{1,2})?$';

-- 2. Extend public.appointments with visit type, consultation mode, and quoted fee snapshot
alter table public.appointments
  add column if not exists visit_type text not null default 'initial',
  add column if not exists consultation_mode text not null default 'in_person',
  add column if not exists quoted_fee text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'appointments_visit_type_check'
  ) then
    alter table public.appointments
      add constraint appointments_visit_type_check
      check (visit_type in ('initial', 'followup'));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'appointments_consultation_mode_check'
  ) then
    alter table public.appointments
      add constraint appointments_consultation_mode_check
      check (consultation_mode in ('in_person', 'online'));
  end if;
end $$;
