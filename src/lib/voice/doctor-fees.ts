import type {
  ClinicService,
  ConsultationMode,
  DoctorServiceFee,
  PublicDoctor,
  VisitType,
} from '@/types/database';

function normalizeKey(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeFeeNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(String(value).replace(/,/g, '').trim());
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num * 100) / 100;
}

export function formatFeeAmount(
  amount: number | null | undefined,
  currency: string | null | undefined = 'PKR'
): string | null {
  const num = normalizeFeeNumber(amount);
  if (num === null) return null;
  const code = (currency?.trim() || 'PKR').toUpperCase();
  const formattedNum = Number.isInteger(num)
    ? num.toLocaleString('en-US')
    : num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${code} ${formattedNum}`;
}

export function parseDoctorServices(raw: unknown): DoctorServiceFee[] {
  if (!Array.isArray(raw)) return [];
  const out: DoctorServiceFee[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    if (!name) continue;
    const durationRaw =
      typeof obj.duration_minutes === 'number'
        ? obj.duration_minutes
        : typeof obj.duration_minutes === 'string' && obj.duration_minutes.trim()
          ? Number(obj.duration_minutes)
          : null;
    const duration =
      durationRaw !== null && Number.isInteger(durationRaw) && durationRaw >= 5 && durationRaw <= 180
        ? durationRaw
        : null;
    const modeRaw = typeof obj.mode === 'string' ? obj.mode.trim().toLowerCase() : 'both';
    const mode: DoctorServiceFee['mode'] =
      modeRaw === 'in_person' || modeRaw === 'online' || modeRaw === 'both' ? modeRaw : 'both';

    out.push({
      id:
        typeof obj.id === 'string' && obj.id.trim()
          ? obj.id.trim()
          : name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      name,
      fee: normalizeFeeNumber(obj.fee),
      followup_fee: normalizeFeeNumber(obj.followup_fee),
      duration_minutes: duration,
      mode,
    });
  }
  return out;
}

export function findDoctorService(
  doctor: Pick<PublicDoctor, 'services_offered'>,
  serviceName: string | null | undefined
): DoctorServiceFee | null {
  const list = doctor.services_offered ?? [];
  const target = normalizeKey(serviceName);
  if (!list.length || !target) return null;

  const exact = list.find((s) => normalizeKey(s.name) === target);
  if (exact) return exact;

  const partial = list.find((s) => {
    const key = normalizeKey(s.name);
    return key && (key.includes(target) || target.includes(key));
  });
  return partial ?? null;
}

function cleanLegacyFeeText(raw: string | null | undefined): string | null {
  const text = (raw ?? '').trim();
  if (!text) return null;
  if (/confirm at clinic|not configured|not provided|tbd|n\/a/i.test(text)) return null;
  return text;
}

export type ResolvedDoctorFee = {
  configured: boolean;
  formatted: string | null;
  currency: string;
  amount: number | null;
  source:
    | 'doctor_service_followup'
    | 'doctor_service'
    | 'doctor_online'
    | 'doctor_followup'
    | 'doctor_initial'
    | 'doctor_legacy_text'
    | 'clinic_service'
    | 'not_configured';
  breakdown: string[];
  message: string;
};

/**
 * Resolves the exact clinic-configured consultation fee for a doctor/service/visit type/mode.
 * Never invents, estimates, or assumes a fee when not configured.
 */
export function resolveDoctorFee({
  doctor,
  clinicServices = [],
  serviceName,
  visitType = 'initial',
  consultationMode = 'in_person',
}: {
  doctor: PublicDoctor;
  clinicServices?: ClinicService[];
  serviceName?: string | null;
  visitType?: VisitType;
  consultationMode?: ConsultationMode;
}): ResolvedDoctorFee {
  const currency = (doctor.fee_currency?.trim() || 'PKR').toUpperCase();
  const initialFmt = formatFeeAmount(doctor.initial_consultation_fee, currency);
  const followupFmt = formatFeeAmount(doctor.followup_fee, currency);
  const onlineFmt = formatFeeAmount(doctor.online_consultation_fee, currency);
  const legacyFmt = cleanLegacyFeeText(doctor.consultation_fee);
  const doctorServices = doctor.services_offered ?? [];

  const breakdown: string[] = [];
  if (initialFmt) breakdown.push(`Initial consultation: ${initialFmt}`);
  else if (legacyFmt) breakdown.push(`Consultation: ${legacyFmt}`);
  if (followupFmt) breakdown.push(`Follow-up: ${followupFmt}`);
  if (onlineFmt) breakdown.push(`Online consultation: ${onlineFmt}`);
  for (const svc of doctorServices) {
    const svcFee = formatFeeAmount(svc.fee, currency);
    const svcFu = formatFeeAmount(svc.followup_fee, currency);
    if (svcFee || svcFu) {
      const parts = [svcFee, svcFu ? `Follow-up ${svcFu}` : null].filter(Boolean).join(', ');
      breakdown.push(`${svc.name}: ${parts}`);
    }
  }

  // 1. Check doctor-specific service pricing first
  const matchedDocService = findDoctorService(doctor, serviceName);
  if (matchedDocService) {
    if (visitType === 'followup' && matchedDocService.followup_fee != null) {
      const fmt = formatFeeAmount(matchedDocService.followup_fee, currency)!;
      return {
        configured: true,
        formatted: fmt,
        currency,
        amount: matchedDocService.followup_fee,
        source: 'doctor_service_followup',
        breakdown,
        message: `${doctor.name}'s follow-up fee for ${matchedDocService.name} is ${fmt}.`,
      };
    }
    if (matchedDocService.fee != null) {
      const fmt = formatFeeAmount(matchedDocService.fee, currency)!;
      return {
        configured: true,
        formatted: fmt,
        currency,
        amount: matchedDocService.fee,
        source: 'doctor_service',
        breakdown,
        message: `${doctor.name}'s fee for ${matchedDocService.name} is ${fmt}.`,
      };
    }
  }

  // 2. Follow-up fee when explicitly requested
  if (visitType === 'followup' && followupFmt) {
    return {
      configured: true,
      formatted: followupFmt,
      currency,
      amount: normalizeFeeNumber(doctor.followup_fee),
      source: 'doctor_followup',
      breakdown,
      message: `${doctor.name}'s follow-up consultation fee is ${followupFmt}${initialFmt ? ` (initial consultation is ${initialFmt})` : ''}.`,
    };
  }

  // 3. Online consultation fee when online mode is requested and configured
  if (consultationMode === 'online' && onlineFmt) {
    return {
      configured: true,
      formatted: onlineFmt,
      currency,
      amount: normalizeFeeNumber(doctor.online_consultation_fee),
      source: 'doctor_online',
      breakdown,
      message: `${doctor.name}'s online consultation fee is ${onlineFmt}.`,
    };
  }

  // 4. Doctor's structured initial consultation fee
  if (initialFmt) {
    const extra = [
      followupFmt ? `Follow-up fee is ${followupFmt}` : null,
      onlineFmt && doctor.supports_online ? `Online consultation is ${onlineFmt}` : null,
    ]
      .filter(Boolean)
      .join('. ');
    return {
      configured: true,
      formatted: initialFmt,
      currency,
      amount: normalizeFeeNumber(doctor.initial_consultation_fee),
      source: 'doctor_initial',
      breakdown,
      message: `${doctor.name}'s consultation fee is ${initialFmt}.${extra ? ` ${extra}.` : ''}`,
    };
  }

  // 5. Doctor's legacy text fee
  if (legacyFmt) {
    return {
      configured: true,
      formatted: legacyFmt,
      currency,
      amount: normalizeFeeNumber(legacyFmt.replace(/[^0-9.]/g, '')),
      source: 'doctor_legacy_text',
      breakdown,
      message: `${doctor.name}'s consultation fee is ${legacyFmt}.`,
    };
  }

  // 6. Clinic service-level fee fallback (when doctor has no override)
  const svcKey = normalizeKey(serviceName);
  if (svcKey && clinicServices.length) {
    const clinicSvc = clinicServices.find((s) => {
      const k = normalizeKey(s.name);
      return k === svcKey || k.includes(svcKey) || svcKey.includes(k);
    });
    const clinicFee = cleanLegacyFeeText(clinicSvc?.fee);
    if (clinicSvc && clinicFee) {
      return {
        configured: true,
        formatted: clinicFee,
        currency,
        amount: normalizeFeeNumber(clinicFee.replace(/[^0-9.]/g, '')),
        source: 'clinic_service',
        breakdown: [...breakdown, `${clinicSvc.name}: ${clinicFee}`],
        message: `The fee for ${clinicSvc.name} with ${doctor.name} is ${clinicFee}.`,
      };
    }
  }

  return {
    configured: false,
    formatted: null,
    currency,
    amount: null,
    source: 'not_configured',
    breakdown,
    message: `The clinic has not published consultation fee details for ${doctor.name} yet. I can have the clinic staff confirm the exact fee for you.`,
  };
}

export function buildDoctorAvailabilitySummary(
  doctor: Pick<PublicDoctor, 'availability' | 'working_days' | 'start_time' | 'end_time' | 'break_times'>
): string {
  const parts: string[] = [];
  if (doctor.working_days && doctor.working_days.length > 0) {
    parts.push(doctor.working_days.join(', '));
  }
  if (doctor.start_time && doctor.end_time) {
    parts.push(`${doctor.start_time}-${doctor.end_time}`);
  }
  if (doctor.break_times && doctor.break_times.trim()) {
    parts.push(`Break: ${doctor.break_times.trim()}`);
  }
  if (parts.length > 0) {
    return parts.join(' | ');
  }
  return doctor.availability?.trim() || '';
}

export function buildDoctorFeeSummary(doctor: PublicDoctor): string {
  const resolved = resolveDoctorFee({ doctor });
  if (!resolved.breakdown.length) {
    return 'Not configured (offer to confirm with clinic staff)';
  }
  return resolved.breakdown.join('; ');
}
