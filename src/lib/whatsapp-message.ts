import type { AppointmentRow, ClinicProfileRow } from '@/types/database';

function safeTimezone(tz: string | null | undefined): string {
  const candidate = tz?.trim() || 'Asia/Karachi';
  try {
    new Intl.DateTimeFormat('en', { timeZone: candidate });
    return candidate;
  } catch {
    return 'Asia/Karachi';
  }
}

export function formatAppointmentDateTimeParts(
  scheduledAt: string,
  timezone: string | null | undefined
): { dateLabel: string; timeLabel: string; gbLabel: string; timezone: string } {
  const tz = safeTimezone(timezone);
  const date = new Date(scheduledAt);
  const dateLabel = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: tz,
  }).format(date);
  const timeLabel = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: tz,
  }).format(date);
  const gbLabel =
    new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: tz,
    }).format(date) + ` (${tz})`;
  return { dateLabel, timeLabel, gbLabel, timezone: tz };
}

/**
 * Formats a clean, dynamic, patient-ready WhatsApp appointment confirmation message.
 * Never includes hardcoded clinic/doctor/date details or private patient_concern notes.
 */
export function buildWhatsAppConfirmationText(
  appointment: Pick<
    AppointmentRow,
    | 'customer_name'
    | 'reference_code'
    | 'service'
    | 'doctor_name'
    | 'requested_doctor'
    | 'scheduled_at'
    | 'requested_time'
    | 'status'
  >,
  clinic: Pick<ClinicProfileRow, 'clinic_name' | 'address' | 'phone' | 'opening_hours' | 'timezone'>
): string {
  const patientName = appointment.customer_name?.trim() || 'there';
  const doctor = appointment.doctor_name || appointment.requested_doctor || 'Assigned Clinic Doctor';
  const service = appointment.service || 'Clinic Consultation';
  const isRescheduled = appointment.status === 'rescheduled';
  const headline = isRescheduled
    ? 'Your appointment has been updated and confirmed.'
    : 'Your appointment has been successfully confirmed.';

  const lines: string[] = [`Hello ${patientName},`, '', headline];

  if (appointment.reference_code) {
    lines.push('', `Appointment Reference: ${appointment.reference_code}`);
  }

  lines.push('', `Clinic: ${clinic.clinic_name}`, `Service: ${service}`, `Doctor: ${doctor}`);

  if (appointment.scheduled_at) {
    const { dateLabel, timeLabel, timezone } = formatAppointmentDateTimeParts(
      appointment.scheduled_at,
      clinic.timezone
    );
    lines.push(`Date: ${dateLabel}`, `Time: ${timeLabel} (${timezone})`);
  } else if (appointment.requested_time) {
    lines.push(`Time: ${appointment.requested_time}`);
  }

  if (clinic.address) {
    lines.push(`Address: ${clinic.address}`);
  }

  if (appointment.reference_code) {
    lines.push(
      '',
      'Please keep your appointment reference number for future changes or inquiries.'
    );
  }

  const contactDetail = clinic.phone ? ` at ${clinic.phone}` : '';
  lines.push(
    '',
    `If you need to reschedule or cancel your appointment, you can contact ${clinic.clinic_name}${contactDetail}${appointment.reference_code ? ' and share your appointment reference number' : ''}.`
  );

  return lines.join('\n');
}

export function prepareWhatsAppMessage(appointment: AppointmentRow, clinic: ClinicProfileRow) {
  const phone = appointment.customer_phone?.replace(/[\s()-]/g, '') ?? '';
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    throw new Error('Add a valid patient number with its country code first.');
  }
  if (!appointment.whatsapp_consent) {
    throw new Error('Verify the patient agreed to receive WhatsApp appointment details first.');
  }
  if (!['requested', 'confirmed', 'rescheduled'].includes(appointment.status)) {
    throw new Error('WhatsApp drafts are available for requested, confirmed, or rescheduled appointments.');
  }
  const confirmed = appointment.status === 'confirmed' || appointment.status === 'rescheduled';
  if (confirmed && !appointment.scheduled_at) {
    throw new Error('Choose the confirmed appointment date and time first.');
  }

  const tz = safeTimezone(clinic.timezone);
  const time = confirmed
    ? formatAppointmentDateTimeParts(appointment.scheduled_at!, tz).gbLabel
    : appointment.requested_time || 'To be agreed';

  const message = [
    `Hello ${appointment.customer_name || 'there'},`,
    confirmed
      ? appointment.status === 'rescheduled'
        ? `Your appointment at ${clinic.clinic_name} has been updated and is confirmed.`
        : `Your appointment at ${clinic.clinic_name} is confirmed.`
      : `${clinic.clinic_name} has received your appointment request. The doctor and slot still need clinic confirmation.`,
    ...(appointment.reference_code ? [`Appointment Reference: ${appointment.reference_code}`] : []),
    `Doctor: ${appointment.doctor_name || appointment.requested_doctor || 'Reception will confirm'}`,
    `Service: ${appointment.service || 'Clinic visit'}`,
    `${confirmed ? 'Appointment' : 'Preferred'} date/time: ${time}`,
    `Clinic address: ${clinic.address}`,
    `Clinic contact: ${clinic.phone}`,
    `Opening hours: ${clinic.opening_hours}`,
    ...(confirmed && appointment.reference_code
      ? ['Please keep your appointment reference number if you need to reschedule or cancel.']
      : []),
  ].join('\n');

  return { message, url: `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(message)}` };
}
