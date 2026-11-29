import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { buildWhatsAppConfirmationText, formatAppointmentDateTimeParts } from '@/lib/whatsapp-message';

export function whatsappSetup() {
  const required = ['META_ACCESS_TOKEN', 'META_PHONE_NUMBER_ID'];
  const missing = required.filter(name => !process.env[name]?.trim());
  return { configured: missing.length === 0, missing };
}
export function whatsappConfigured() {
  return whatsappSetup().configured;
}

function normalizeStaffPhone(raw: string | null | undefined): string {
  const digits = raw?.replace(/[\s()-]/g, '') ?? '';
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits;
  if (/^03\d{9}$/.test(digits)) return `+92${digits.slice(1)}`;
  if (/^923\d{9}$/.test(digits)) return `+${digits}`;
  return digits;
}

function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: string }).code;
  const msg = String((error as { message?: string }).message ?? '');
  return code === '42703' || code === 'PGRST204' || /column .* does not exist|schema cache/i.test(msg);
}

export type WhatsAppSendResult = {
  sent: boolean;
  skipped?: boolean;
  status: string;
  messageId?: string | null;
  error?: string | null;
};

/**
 * Sends an official Meta WhatsApp Cloud API confirmation for a confirmed or rescheduled appointment.
 * Strictly tenant-scoped, idempotent via atomic status claim, and never simulates delivery when
 * WhatsApp credentials are missing.
 */
export async function sendAppointmentConfirmation(
  id: string,
  userId: string,
  options?: { postCall?: boolean; allowRetry?: boolean }
): Promise<WhatsAppSendResult> {
  const { data: appointment, error } = await supabaseAdmin
    .from('appointments')
    .select('*')
    .eq('id', id)
    .eq('user_id', userId)
    .single();
  if (error || !appointment) throw new Error('Could not load appointment for notification');

  // Never send a confirmation message for unconfirmed/pending/cancelled bookings
  if (!['confirmed', 'rescheduled'].includes(appointment.status)) {
    return { sent: false, skipped: true, status: appointment.whatsapp_status };
  }

  // Strict idempotency guard: never duplicate an in-flight, accepted, delivered, read, or unknown send
  if (['sending', 'accepted', 'sent', 'delivered', 'read', 'unknown'].includes(appointment.whatsapp_status)) {
    return { sent: false, skipped: true, status: appointment.whatsapp_status };
  }

  const { data: clinic } = await supabaseAdmin
    .from('clinic_profiles')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();

  const requestedByPatientOrPolicy = Boolean(
    appointment.whatsapp_consent || clinic?.auto_send_whatsapp || appointment.whatsapp_status === 'queued'
  );

  // During automatic post-call dispatch, if neither caller requested WhatsApp nor clinic policy enables auto-send, do nothing.
  if (options?.postCall && !requestedByPatientOrPolicy) {
    return { sent: false, skipped: true, status: appointment.whatsapp_status };
  }

  const phone = appointment.customer_phone?.replace(/[\s()-]/g, '') ?? '';
  const templateName = process.env.WHATSAPP_APPOINTMENT_TEMPLATE?.trim();

  let reason = '';
  if (!whatsappConfigured()) {
    reason = 'WhatsApp Business API is not configured (missing META_ACCESS_TOKEN or META_PHONE_NUMBER_ID).';
  } else if (!clinic) {
    reason = 'Complete your clinic profile in Settings.';
  } else if (!requestedByPatientOrPolicy) {
    reason = 'The patient has not agreed to receive a WhatsApp confirmation.';
  } else if (!appointment.scheduled_at) {
    reason = 'Confirmed appointment date and time are required before sending WhatsApp confirmation.';
  } else if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    reason = 'A valid international patient number is required, for example +923001234567.';
  }

  if (reason) {
    const { error: updateError } = await supabaseAdmin
      .from('appointments')
      .update({ whatsapp_status: 'setup_required', whatsapp_error: reason })
      .eq('id', id)
      .eq('user_id', userId);
    if (updateError) throw new Error('Could not save WhatsApp setup status');
    return { sent: false, status: 'setup_required', error: reason };
  }
  if (!clinic) {
    return { sent: false, status: 'setup_required', error: 'Complete your clinic profile in Settings.' };
  }

  // Atomic idempotent claim prevents duplicate concurrent sends across workers/retries
  const { data: claimed, error: claimError } = await supabaseAdmin
    .from('appointments')
    .update({ whatsapp_status: 'sending', whatsapp_error: null })
    .eq('id', id)
    .eq('user_id', userId)
    .in('whatsapp_status', ['not_sent', 'not_requested', 'queued', 'failed', 'setup_required'])
    .select('id')
    .maybeSingle();
  if (claimError) throw new Error('Could not claim appointment notification');
  if (!claimed) {
    return { sent: false, skipped: true, status: appointment.whatsapp_status };
  }

  const { gbLabel } = formatAppointmentDateTimeParts(appointment.scheduled_at!, clinic.timezone);
  const doctorLabel = appointment.doctor_name || appointment.requested_doctor;
  const refSuffix = appointment.reference_code ? ` (Ref: ${appointment.reference_code})` : '';
  const serviceLabel =
    (appointment.service || 'Clinic visit') +
    (doctorLabel ? ` with ${doctorLabel}` : '') +
    refSuffix;
  const values = [
    appointment.customer_name || 'Patient',
    clinic.clinic_name,
    serviceLabel,
    gbLabel,
    clinic.address,
    clinic.phone,
    clinic.opening_hours,
  ];

  let status = 'unknown';
  let messageId: string | null = null;
  let failure: string | null = null;

  try {
    const version = process.env.META_GRAPH_API_VERSION?.trim() || 'v21.0';
    const sender = process.env.META_PHONE_NUMBER_ID!.trim();
    if (!/^v\d+\.\d+$/.test(version) || !/^\d+$/.test(sender)) {
      throw new Error('Invalid WhatsApp sender or Graph API version');
    }

    const bodyPayload = templateName
      ? {
          messaging_product: 'whatsapp',
          to: phone.slice(1),
          type: 'template',
          template: {
            name: templateName,
            language: { code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en_US' },
            components: [
              {
                type: 'body',
                parameters: values.map(value => ({
                  type: 'text',
                  text: value.replace(/\s+/g, ' ').trim(),
                })),
              },
            ],
          },
        }
      : {
          messaging_product: 'whatsapp',
          to: phone.slice(1),
          type: 'text',
          text: {
            body: buildWhatsAppConfirmationText(appointment, clinic),
          },
        };

    const response = await fetch(`https://graph.facebook.com/${version}/${sender}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyPayload),
      signal: AbortSignal.timeout(15000),
    });

    const result = await response.json();
    if (!response.ok) {
      status = 'failed';
      const errCode = result?.error?.code ?? response.status;
      const errMsg = typeof result?.error?.message === 'string' ? ` ${result.error.message}` : '';
      failure = `WhatsApp rejected the message (code ${errCode}).${errMsg} Check the sender, template and recipient in Meta.`;
    } else if (typeof result?.messages?.[0]?.id === 'string') {
      status = 'accepted';
      messageId = result.messages[0].id;
    } else {
      failure = 'WhatsApp response was incomplete. Check Meta before retrying.';
    }
  } catch {
    // A timeout may happen after Meta accepts a send. Do not automatically retry.
    failure = 'Send outcome is unknown. Check Meta before sending another confirmation.';
  }

  const nextRetryCount = (typeof appointment.whatsapp_retry_count === 'number' ? appointment.whatsapp_retry_count : 0) + (options?.allowRetry ? 1 : 0);
  const savePayload = {
    whatsapp_status: status,
    whatsapp_message_id: messageId,
    whatsapp_error: failure,
    whatsapp_sent_at: messageId ? new Date().toISOString() : null,
    ...(options?.allowRetry ? { whatsapp_retry_count: nextRetryCount } : {}),
  };

  let { error: saveError } = await supabaseAdmin
    .from('appointments')
    .update(savePayload)
    .eq('id', id)
    .eq('user_id', userId)
    .eq('whatsapp_status', 'sending');

  if (saveError && options?.allowRetry && isMissingColumnError(saveError)) {
    const { whatsapp_retry_count: _ignored, ...fallbackPayload } = savePayload;
    const fallbackRes = await supabaseAdmin
      .from('appointments')
      .update(fallbackPayload)
      .eq('id', id)
      .eq('user_id', userId)
      .eq('whatsapp_status', 'sending');
    saveError = fallbackRes.error;
  }

  if (saveError) throw new Error('Could not save WhatsApp send result; check Meta before retrying');
  return { sent: status === 'accepted', status, messageId, error: failure };
}

/**
 * Notify a clinic's designated staff member after a booking is persisted.
 * Supports WhatsApp text alert (via existing Meta Cloud API credentials)
 * and/or a clinic-configured HTTPS webhook. Never throws so a notification
 * failure cannot roll back a saved appointment.
 */
export async function notifyClinicStaff({
  clinic,
  appointment,
}: {
  clinic: {
    clinic_name: string;
    phone?: string | null;
    timezone?: string | null;
    staff_notify_phone?: string | null;
    staff_webhook_url?: string | null;
  } | null;
  appointment: {
    id: string;
    reference_code?: string | null;
    customer_name: string | null;
    customer_phone: string | null;
    service: string | null;
    doctor_name: string | null;
    requested_time: string | null;
    patient_concern: string | null;
  };
}): Promise<{ whatsappSent: boolean; webhookSent: boolean }> {
  let whatsappSent = false;
  let webhookSent = false;
  if (!clinic) return { whatsappSent, webhookSent };

  const staffPhone = normalizeStaffPhone(clinic.staff_notify_phone);
  if (staffPhone && /^\+[1-9]\d{7,14}$/.test(staffPhone) && whatsappConfigured()) {
    try {
      const version = process.env.META_GRAPH_API_VERSION?.trim() || 'v21.0';
      const sender = process.env.META_PHONE_NUMBER_ID!.trim();
      if (/^v\d+\.\d+$/.test(version) && /^\d+$/.test(sender)) {
        const text = [
          `New booking at ${clinic.clinic_name}`,
          appointment.reference_code ? `Reference: ${appointment.reference_code}` : null,
          `Patient: ${appointment.customer_name || 'Unknown'} (${appointment.customer_phone || 'No phone'})`,
          `Service: ${appointment.service || 'Consultation'}`,
          `Doctor: ${appointment.doctor_name || 'To be assigned'}`,
          `Slot: ${appointment.requested_time || 'To be confirmed'}`,
          appointment.patient_concern ? `Concern: ${appointment.patient_concern}` : null,
        ]
          .filter(Boolean)
          .join('\n');

        const res = await fetch(`https://graph.facebook.com/${version}/${sender}/messages`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: staffPhone.slice(1),
            type: 'text',
            text: { body: text },
          }),
          signal: AbortSignal.timeout(10000),
        });
        whatsappSent = res.ok;
      }
    } catch (err) {
      console.warn('Staff WhatsApp notification failed:', err instanceof Error ? err.message : 'Unknown');
    }
  }

  const webhookUrl = clinic.staff_webhook_url?.trim();
  if (webhookUrl && /^https:\/\/.+/i.test(webhookUrl)) {
    try {
      const parsed = new URL(webhookUrl);
      const host = parsed.hostname.toLowerCase();
      const isPrivate =
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '::1' ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^169\.254\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host);
      if (!isPrivate) {
        const res = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'appointment.booked',
            clinic_name: clinic.clinic_name,
            timezone: clinic.timezone || 'Asia/Karachi',
            appointment,
            sent_at: new Date().toISOString(),
          }),
          signal: AbortSignal.timeout(8000),
        });
        webhookSent = res.ok;
      }
    } catch (err) {
      console.warn('Staff webhook notification failed:', err instanceof Error ? err.message : 'Unknown');
    }
  }

  return { whatsappSent, webhookSent };
}
