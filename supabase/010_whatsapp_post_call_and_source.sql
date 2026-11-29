-- ============================================================
-- Automated Post-Call WhatsApp Confirmations & Booking Source
-- Run in Supabase SQL Editor after 009_appointment_reference_and_history.sql.
-- Safe and idempotent to re-run.
-- ============================================================

-- 1. Clinic-level policy toggle for automatic WhatsApp confirmations after voice calls
alter table public.clinic_profiles
  add column if not exists auto_send_whatsapp boolean not null default false;

-- 2. Booking source tracking & WhatsApp retry counter on appointments
alter table public.appointments
  add column if not exists booking_source text not null default 'ai_voice_call',
  add column if not exists whatsapp_retry_count integer not null default 0;
 
-- Backfill booking_source for existing manually created dashboard appointments
update public.appointments
set booking_source = 'manual_dashboard'
where booking_source = 'ai_voice_call'
  and call_summary ilike 'Manually scheduled in dashboard%';

-- Enforce clean allowed booking_source values
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'appointments_booking_source_check'
      and conrelid = 'public.appointments'::regclass
  ) then
    alter table public.appointments
      add constraint appointments_booking_source_check
      check (booking_source in ('ai_voice_call', 'manual_dashboard', 'legacy_voice_call'));
  end if;
end $$;

-- Helpful index for tenant-scoped live dashboard polling
create index if not exists appointments_user_created_idx
  on public.appointments(user_id, created_at desc);
