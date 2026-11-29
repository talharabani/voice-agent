import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { normalizeFeeNumber, parseDoctorServices } from '@/lib/voice/doctor-fees';
import type { ClinicProfileRow, ClinicService, DoctorRow, PublicDoctor } from '@/types/database';

export type ClinicDirectory = {
  clinic: ClinicProfileRow | null;
  doctors: PublicDoctor[];
  services: ClinicService[];
  available: boolean;
};

export function parseClinicServices(raw: unknown): ClinicService[] {
  if (!Array.isArray(raw)) return [];
  const out: ClinicService[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!name) continue;
    const duration =
      typeof obj.duration_minutes === 'number' &&
      Number.isInteger(obj.duration_minutes) &&
      obj.duration_minutes >= 5 &&
      obj.duration_minutes <= 180
        ? obj.duration_minutes
        : null;
    out.push({
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      name,
      category: typeof obj.category === 'string' ? obj.category.trim() : '',
      description: typeof obj.description === 'string' ? obj.description.trim() : '',
      fee: typeof obj.fee === 'string' ? obj.fee.trim() : '',
      duration_minutes: duration,
      doctor_ids: Array.isArray(obj.doctor_ids)
        ? obj.doctor_ids.filter((id): id is string => typeof id === 'string')
        : [],
    });
  }
  return out;
}

export function publicDoctor(doctor: DoctorRow): PublicDoctor {
  const {
    id,
    name,
    title,
    specialty,
    additional_specialties,
    qualifications,
    certifications,
    experience_years,
    description,
    photo_url,
    availability,
    working_days,
    start_time,
    end_time,
    break_times,
    supports_in_person,
    supports_online,
    fee_currency,
    initial_consultation_fee,
    followup_fee,
    online_consultation_fee,
    services_offered,
    consultation_fee,
    slot_duration_minutes,
    max_appointments_per_slot,
    followup_rules,
    cancellation_policy,
    booking_restrictions,
    languages,
    concern_keywords,
  } = doctor;
  return {
    id,
    name,
    title: title ?? '',
    specialty,
    additional_specialties: Array.isArray(additional_specialties) ? additional_specialties : [],
    qualifications,
    certifications: certifications ?? '',
    experience_years,
    description,
    photo_url,
    availability,
    working_days: Array.isArray(working_days) ? working_days : [],
    start_time: start_time ?? '',
    end_time: end_time ?? '',
    break_times: break_times ?? '',
    supports_in_person: supports_in_person ?? true,
    supports_online: supports_online ?? false,
    fee_currency: fee_currency || 'PKR',
    initial_consultation_fee: normalizeFeeNumber(initial_consultation_fee),
    followup_fee: normalizeFeeNumber(followup_fee),
    online_consultation_fee: normalizeFeeNumber(online_consultation_fee),
    services_offered: parseDoctorServices(services_offered),
    consultation_fee: consultation_fee ?? '',
    slot_duration_minutes: slot_duration_minutes ?? null,
    max_appointments_per_slot: max_appointments_per_slot ?? 1,
    followup_rules: followup_rules ?? '',
    cancellation_policy: cancellation_policy ?? '',
    booking_restrictions: booking_restrictions ?? '',
    languages,
    concern_keywords,
  };
}

export async function loadClinicDirectory(userId: string): Promise<ClinicDirectory> {
  const [clinicRes, doctorsRes] = await Promise.all([
    supabaseAdmin.from('clinic_profiles').select('*').eq('user_id', userId).maybeSingle(),
    supabaseAdmin.from('doctors').select('*').eq('user_id', userId).eq('is_active', true).order('name'),
  ]);
  if (clinicRes.error || doctorsRes.error) {
    console.error('Clinic directory could not be loaded', clinicRes.error?.code, doctorsRes.error?.code);
  }
  const clinic = clinicRes.data
    ? { ...clinicRes.data, services: parseClinicServices(clinicRes.data.services) }
    : null;
  return {
    clinic,
    doctors: (doctorsRes.data ?? []).map(publicDoctor),
    services: clinic?.services ?? [],
    available: !doctorsRes.error,
  };
}
