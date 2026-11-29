import type { AppointmentRow, BookingSource } from '@/types/database';

export type AppointmentDashboardStats = {
  todayDateKey: string;
  timezone: string;
  todayTotal: number;
  confirmed: number;
  pending: number;
  cancelled: number;
  rescheduled: number;
  total: number;
};

export function safeClinicTimezone(timezone: string | null | undefined): string {
  const candidate = timezone?.trim() || 'Asia/Karachi';
  try {
    new Intl.DateTimeFormat('en', { timeZone: candidate });
    return candidate;
  } catch {
    return 'Asia/Karachi';
  }
}

export function formatDateKeyInTimezone(date: Date, timezone: string): string {
  const tz = safeClinicTimezone(timezone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function getAppointmentDateKeyInTimezone(
  appointment: Pick<AppointmentRow, 'scheduled_at' | 'requested_time'>,
  timezone: string
): string | null {
  if (appointment.scheduled_at) {
    const parsed = new Date(appointment.scheduled_at);
    if (!Number.isNaN(parsed.getTime())) {
      return formatDateKeyInTimezone(parsed, timezone);
    }
  }
  if (appointment.requested_time) {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(appointment.requested_time.trim());
    if (m) return m[1];
  }
  return null;
}

export function computeAppointmentStats(
  appointments: Array<Pick<AppointmentRow, 'status' | 'scheduled_at' | 'requested_time'>>,
  timezone: string | null | undefined,
  now: Date = new Date()
): AppointmentDashboardStats {
  const tz = safeClinicTimezone(timezone);
  const todayDateKey = formatDateKeyInTimezone(now, tz);

  let todayTotal = 0;
  let confirmed = 0;
  let pending = 0;
  let cancelled = 0;
  let rescheduled = 0;

  for (const appt of appointments) {
    if (appt.status === 'confirmed') confirmed++;
    else if (appt.status === 'pending' || appt.status === 'requested') pending++;
    else if (appt.status === 'cancelled') cancelled++;
    else if (appt.status === 'rescheduled') rescheduled++;

    if (appt.status !== 'cancelled') {
      const dateKey = getAppointmentDateKeyInTimezone(appt, tz);
      if (dateKey === todayDateKey) {
        todayTotal++;
      }
    }
  }

  return {
    todayDateKey,
    timezone: tz,
    todayTotal,
    confirmed,
    pending,
    cancelled,
    rescheduled,
    total: appointments.length,
  };
}

export function deriveBookingSource(
  appointment: Pick<AppointmentRow, 'booking_source' | 'call_summary'>
): BookingSource {
  if (
    appointment.booking_source === 'ai_voice_call' ||
    appointment.booking_source === 'manual_dashboard' ||
    appointment.booking_source === 'legacy_voice_call'
  ) {
    return appointment.booking_source;
  }
  if (appointment.call_summary?.startsWith('Manually scheduled in dashboard')) {
    return 'manual_dashboard';
  }
  return 'ai_voice_call';
}
