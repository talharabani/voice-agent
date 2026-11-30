import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiErrorResponse, ApiError } from '@/lib/api-helpers';
import { requireWorkerSecret } from '@/lib/worker-auth';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { loadClinicDirectory } from '@/lib/clinic-directory';
import { notifyClinicStaff, sendAppointmentConfirmation, whatsappConfigured } from '@/lib/whatsapp';
import {
  checkSlotOverlap,
  findAvailableSlotsForDate,
  matchClinicDoctor,
  matchClinicService,
  resolveDateInput,
  resolveSlotDurationMinutes,
  resolveTimeInput,
  validateSlotRequest,
} from '@/lib/voice/slot-utils';
import {
  doctorOffersService,
  generateFiveDigitReferenceCode,
  normalizeLegacyReferenceCode,
  normalizePhoneForStorage,
  normalizeReferenceCode,
  verifyCallerPhone,
} from '@/lib/voice/appointment-ref';
import { findDoctorService, resolveDoctorFee } from '@/lib/voice/doctor-fees';
import type { AppointmentModification, AppointmentRow } from '@/types/database';

function normalizePhone(raw: string): string {
  return normalizePhoneForStorage(raw);
}

async function allocateUniqueFiveDigitCode(userId: string): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = generateFiveDigitReferenceCode();
    const { data, error } = await supabaseAdmin
      .from('appointments')
      .select('id')
      .eq('user_id', userId)
      .eq('reference_code', candidate)
      .maybeSingle();
    if (error && isMissingColumnError(error)) {
      return candidate;
    }
    if (!data) {
      return candidate;
    }
  }
  return generateFiveDigitReferenceCode();
}

async function findTenantAppointmentByReference(
  userId: string,
  rawRef: string
): Promise<{ row: AppointmentRow | null; normalizedInput: string | null; schemaMissing?: boolean }> {
  const fiveDigit = normalizeReferenceCode(rawRef);
  const legacyRef = normalizeLegacyReferenceCode(rawRef);
  const normalizedInput = fiveDigit ?? legacyRef;
  if (!normalizedInput) {
    return { row: null, normalizedInput: null };
  }

  // 1. Primary exact match on tenant-scoped reference_code (5-digit or unmigrated legacy)
  const { data: exact, error: exactErr } = await supabaseAdmin
    .from('appointments')
    .select('*')
    .eq('user_id', userId)
    .eq('reference_code', normalizedInput)
    .maybeSingle();

  if (exactErr) {
    if (isMissingColumnError(exactErr)) {
      return { row: null, normalizedInput, schemaMissing: true };
    }
    throw exactErr;
  }
  if (exact) {
    return { row: exact as AppointmentRow, normalizedInput };
  }

  // 2. If caller gave a legacy APT-YYYY-NNNNN code after migration 012, match legacy_reference_code
  if (legacyRef) {
    const { data: legacyRow, error: legacyErr } = await supabaseAdmin
      .from('appointments')
      .select('*')
      .eq('user_id', userId)
      .eq('legacy_reference_code', legacyRef)
      .maybeSingle();
    if (legacyErr && !isMissingColumnError(legacyErr)) {
      throw legacyErr;
    }
    if (legacyRow) {
      return { row: legacyRow as AppointmentRow, normalizedInput };
    }
  }

  // 3. If caller gave a 5-digit suffix for an unmigrated APT-YYYY-NNNNN record within this clinic
  if (fiveDigit) {
    const { data: suffixRows, error: suffixErr } = await supabaseAdmin
      .from('appointments')
      .select('*')
      .eq('user_id', userId)
      .ilike('reference_code', `%-${fiveDigit}`)
      .limit(2);
    if (!suffixErr && suffixRows && suffixRows.length === 1) {
      return { row: suffixRows[0] as AppointmentRow, normalizedInput };
    }
  }

  return { row: null, normalizedInput };
}

function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: string }).code;
  const msg = String((error as { message?: string }).message ?? '');
  return code === '42703' || code === 'PGRST204' || /column .* does not exist|schema cache/i.test(msg);
}

function extractDateAndTime(requestedTime: string | null, scheduledAt: string | null, timezone: string): { date: string; time: string } | null {
  if (requestedTime) {
    const m = /^(\d{4}-\d{2}-\d{2})[\sT]+(\d{1,2}):(\d{2})/.exec(requestedTime.trim());
    if (m) {
      return { date: m[1], time: `${m[2].padStart(2, '0')}:${m[3]}` };
    }
  }
  if (scheduledAt) {
    const d = new Date(scheduledAt);
    if (!Number.isNaN(d.getTime())) {
      try {
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: timezone,
          hour12: false,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        }).formatToParts(d);
        const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
        return {
          date: `${get('year')}-${get('month')}-${get('day')}`,
          time: `${String(Number(get('hour')) % 24).padStart(2, '0')}:${get('minute')}`,
        };
      } catch {
        return {
          date: d.toISOString().slice(0, 10),
          time: d.toISOString().slice(11, 16),
        };
      }
    }
  }
  return null;
}

const bookingActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('get_doctor_fee'),
    agent_id: z.string().uuid(),
    doctor: z.string().min(1).max(160),
    service: z.string().max(160).optional().default(''),
    visit_type: z.enum(['initial', 'followup']).optional().default('initial'),
    consultation_mode: z.enum(['in_person', 'online']).optional().default('in_person'),
  }),
  z.object({
    action: z.literal('check_availability'),
    agent_id: z.string().uuid(),
    doctor: z.string().min(1).max(160),
    date: z.string().min(1).max(40),
    time: z.string().min(1).max(40),
    service: z.string().max(160).optional().default(''),
    visit_type: z.enum(['initial', 'followup']).optional().default('initial'),
    consultation_mode: z.enum(['in_person', 'online']).optional().default('in_person'),
    exclude_reference_code: z.string().max(40).optional().default(''),
  }),
  z.object({
    action: z.literal('get_available_slots'),
    agent_id: z.string().uuid(),
    doctor: z.string().min(1).max(160),
    date: z.string().min(1).max(40),
    service: z.string().max(160).optional().default(''),
    consultation_mode: z.enum(['in_person', 'online']).optional().default('in_person'),
    exclude_reference_code: z.string().max(40).optional().default(''),
  }),
  z.object({
    action: z.literal('book_appointment'),
    agent_id: z.string().uuid(),
    name: z.string().min(1).max(160),
    phone: z.string().min(4).max(40),
    doctor: z.string().min(1).max(160),
    date: z.string().min(1).max(40),
    time: z.string().min(1).max(40),
    service: z.string().max(160).optional().default(''),
    reason: z.string().max(500).optional().default(''),
    visit_type: z.enum(['initial', 'followup']).optional().default('initial'),
    consultation_mode: z.enum(['in_person', 'online']).optional().default('in_person'),
    whatsapp_requested: z.boolean().optional().default(false),
  }),
  z.object({
    action: z.literal('lookup_appointment'),
    agent_id: z.string().uuid(),
    reference_code: z.string().min(3).max(40),
    phone: z.string().min(4).max(40),
  }),
  z.object({
    action: z.literal('modify_appointment'),
    agent_id: z.string().uuid(),
    reference_code: z.string().min(3).max(40),
    phone: z.string().min(4).max(40),
    new_date: z.string().max(40).optional().default(''),
    new_time: z.string().max(40).optional().default(''),
    new_doctor: z.string().max(160).optional().default(''),
    new_service: z.string().max(160).optional().default(''),
    cancel: z.boolean().optional().default(false),
    reason: z.string().max(500).optional().default(''),
  }),
  z.object({
    action: z.literal('request_whatsapp_confirmation'),
    agent_id: z.string().uuid(),
    appointment_id: z.string().uuid().optional(),
    reference_code: z.string().max(40).optional().default(''),
    phone: z.string().max(40).optional().default(''),
  }),
  z.object({
    action: z.literal('call_ended'),
    agent_id: z.string().uuid(),
    room_name: z.string().max(160).optional().default(''),
    duration_seconds: z.number().int().min(0).max(86400).optional(),
    transcript: z
      .array(
        z.object({
          role: z.string().max(32),
          content: z.string().max(4000),
        })
      )
      .max(400)
      .optional()
      .default([]),
    appointment_ids: z.array(z.string().uuid()).max(20).optional().default([]),
    reference_codes: z.array(z.string().max(40)).max(20).optional().default([]),
  }),
  z.object({
    action: z.literal('send_whatsapp_confirmation'),
    agent_id: z.string().uuid(),
    phone: z.string().min(4).max(40),
    message: z.string().min(1).max(1000),
    reference_code: z.string().max(40).optional().default(''),
  }),
]);

export async function POST(request: Request) {
  try {
    requireWorkerSecret(request);

    const parsed = bookingActionSchema.safeParse(await request.json());
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message ?? 'Invalid booking payload', 422);
    }
    const input = parsed.data;

    // Strictly scope every operation to an active agent and its owning clinic tenant (agent.user_id)
    const { data: agent, error: agentError } = await supabaseAdmin
      .from('agents')
      .select('id, user_id, timezone, is_active')
      .eq('id', input.agent_id)
      .eq('is_active', true)
      .maybeSingle();

    if (agentError) throw agentError;
    if (!agent) throw new ApiError('Active agent not found.', 404);

    // -----------------------------------------------------------------------
    // GET DOCTOR CONSULTATION FEE (strictly clinic-configured, never invented)
    // -----------------------------------------------------------------------
    if (input.action === 'get_doctor_fee') {
      const directory = await loadClinicDirectory(agent.user_id);
      const doctorMatch = matchClinicDoctor(input.doctor, directory.doctors);
      if (!doctorMatch.ok || !doctorMatch.doctor) {
        return NextResponse.json({
          ok: false,
          configured: false,
          message: doctorMatch.ok
            ? 'No doctors are configured for this clinic yet. Our staff can confirm fees for you.'
            : doctorMatch.message,
        });
      }

      const doctor = doctorMatch.doctor;
      if (input.service.trim()) {
        const compat = doctorOffersService(doctor, input.service.trim(), directory.services);
        if (!compat.ok) {
          return NextResponse.json({ ok: false, configured: false, message: compat.message });
        }
      }

      if (input.consultation_mode === 'online' && doctor.supports_online === false) {
        return NextResponse.json({
          ok: true,
          configured: false,
          doctor: doctor.name,
          supports_online: false,
          message: `${doctor.name} currently offers in-person consultations only at this clinic.`,
        });
      }

      const fee = resolveDoctorFee({
        doctor,
        clinicServices: directory.services,
        serviceName: input.service,
        visitType: input.visit_type,
        consultationMode: input.consultation_mode,
      });

      return NextResponse.json({
        ok: true,
        doctor: doctor.name,
        specialty: doctor.specialty,
        configured: fee.configured,
        fee: fee.formatted,
        currency: fee.currency,
        breakdown: fee.breakdown,
        followup_rules: doctor.followup_rules || '',
        supports_in_person: doctor.supports_in_person ?? true,
        supports_online: doctor.supports_online ?? false,
        message: fee.message + (doctor.followup_rules ? ` Note: ${doctor.followup_rules}` : ''),
      });
    }

    // -----------------------------------------------------------------------
    // LOOKUP EXISTING APPOINTMENT (strictly tenant-scoped + caller phone verified)
    // -----------------------------------------------------------------------
    if (input.action === 'lookup_appointment') {
      const lookup = await findTenantAppointmentByReference(agent.user_id, input.reference_code);
      if (lookup.schemaMissing) {
        return NextResponse.json({
          ok: false,
          verified: false,
          message: 'Appointment reference lookup requires running the latest database migration.',
        });
      }
      if (!lookup.normalizedInput) {
        return NextResponse.json({
          ok: false,
          verified: false,
          message:
            'That reference number looks incomplete. Please share your 5-digit appointment reference number, like 48291.',
        });
      }

      const existing = lookup.row;
      // Never reveal whether a reference exists when phone verification fails (prevents guessing/enumeration)
      if (!existing || !verifyCallerPhone(existing.customer_phone, input.phone)) {
        return NextResponse.json({
          ok: false,
          verified: false,
          message:
            'I could not verify an appointment with that reference number and phone number at this clinic. Please double-check both and try again.',
        });
      }

      const refDisplay = existing.reference_code ?? lookup.normalizedInput;
      return NextResponse.json({
        ok: true,
        verified: true,
        appointment: {
          id: existing.id,
          reference_code: refDisplay,
          status: existing.status,
          customer_name: existing.customer_name,
          service: existing.service,
          doctor_name: existing.doctor_name || existing.requested_doctor,
          requested_time: existing.requested_time,
          scheduled_at: existing.scheduled_at,
          modification_count: Array.isArray(existing.modification_history)
            ? existing.modification_history.length
            : 0,
        },
        message: `Verified appointment ${refDisplay}: ${existing.service || 'Clinic consultation'} with ${existing.doctor_name || existing.requested_doctor || 'clinic doctor'} at ${existing.requested_time || 'unscheduled time'} (status: ${existing.status}).`,
      });
    }

    // -----------------------------------------------------------------------
    // GET AVAILABLE SLOTS ON A DATE (real availability, never fabricated)
    // -----------------------------------------------------------------------
    if (input.action === 'get_available_slots') {
      const directory = await loadClinicDirectory(agent.user_id);

      const serviceMatch = matchClinicService(input.service, directory.services, directory.doctors);
      if (!serviceMatch.ok) {
        return NextResponse.json({ ok: false, slots: [], message: serviceMatch.message });
      }

      const doctorMatch = matchClinicDoctor(input.doctor, directory.doctors);
      if (!doctorMatch.ok) {
        return NextResponse.json({ ok: false, slots: [], message: doctorMatch.message });
      }

      const canonicalDoctor = doctorMatch.doctor;
      const resolvedService = serviceMatch.label || input.service.trim();
      if (canonicalDoctor && resolvedService) {
        const compat = doctorOffersService(canonicalDoctor, resolvedService, directory.services);
        if (!compat.ok) {
          return NextResponse.json({ ok: false, slots: [], message: compat.message });
        }
      }

      const doctorName = canonicalDoctor?.name ?? input.doctor.trim();
      const timezone = directory.clinic?.timezone || agent.timezone || 'Asia/Karachi';
      const resolvedDate = resolveDateInput(input.date, timezone);
      if (!resolvedDate) {
        return NextResponse.json({
          ok: false,
          slots: [],
          message: 'Please provide a valid date (for example YYYY-MM-DD, tomorrow, or a day of the week like Friday).',
        });
      }

      const matchedDocService = canonicalDoctor
        ? findDoctorService(canonicalDoctor, resolvedService)
        : null;
      if (canonicalDoctor) {
        if (input.consultation_mode === 'online' && canonicalDoctor.supports_online === false) {
          return NextResponse.json({
            ok: false,
            slots: [],
            message: `${doctorName} offers in-person consultations only at this clinic.`,
          });
        }
        if (input.consultation_mode === 'in_person' && canonicalDoctor.supports_in_person === false) {
          return NextResponse.json({
            ok: false,
            slots: [],
            message: `${doctorName} offers online consultations only at this clinic.`,
          });
        }
      }
      const slotMinutes = resolveSlotDurationMinutes({
        service: serviceMatch.service,
        doctorServiceDuration: matchedDocService?.duration_minutes,
        doctor: canonicalDoctor,
        clinic: directory.clinic,
      });

      let excludeId: string | undefined;
      if (input.exclude_reference_code) {
        const ownLookup = await findTenantAppointmentByReference(agent.user_id, input.exclude_reference_code);
        excludeId = ownLookup.row?.id;
      }

      const query = supabaseAdmin
        .from('appointments')
        .select('id, scheduled_at, requested_time')
        .eq('user_id', agent.user_id)
        .neq('status', 'cancelled');

      const { data: existingRows, error: conflictError } = canonicalDoctor
        ? await query.or(`doctor_id.eq.${canonicalDoctor.id},requested_doctor.ilike.${doctorName}`)
        : await query.ilike('requested_doctor', doctorName);

      if (conflictError) throw conflictError;

      const available = findAvailableSlotsForDate({
        date: resolvedDate,
        timezone,
        clinicHours: directory.clinic?.opening_hours,
        offDays: directory.clinic?.off_days,
        doctorAvailability: canonicalDoctor?.availability,
        workingDays: canonicalDoctor?.working_days,
        startTime: canonicalDoctor?.start_time,
        endTime: canonicalDoctor?.end_time,
        breakTimes: canonicalDoctor?.break_times,
        slotMinutes,
        maxPerSlot: canonicalDoctor?.max_appointments_per_slot ?? 1,
        existingRows: existingRows ?? [],
        excludeAppointmentId: excludeId,
      });

      if (!available.ok) {
        return NextResponse.json({ ok: false, slots: [], date: resolvedDate, message: available.message });
      }

      if (!available.slots.length) {
        return NextResponse.json({
          ok: true,
          slots: [],
          date: resolvedDate,
          doctor: doctorName,
          message: `No open slots remain with ${doctorName} on ${resolvedDate}. Please suggest another date.`,
        });
      }

      return NextResponse.json({
        ok: true,
        slots: available.slots,
        date: resolvedDate,
        slot_minutes: slotMinutes,
        doctor: doctorName,
        message: `Available ${slotMinutes}-minute slots with ${doctorName} on ${resolvedDate}: ${available.slots.slice(0, 6).join(', ')}.`,
      });
    }

    // -----------------------------------------------------------------------
    // MODIFY / RESCHEDULE / CHANGE DOCTOR / CANCEL EXISTING APPOINTMENT
    // Updates the SAME record, keeps reference_code unchanged, appends audit history.
    // -----------------------------------------------------------------------
    if (input.action === 'modify_appointment') {
      const lookup = await findTenantAppointmentByReference(agent.user_id, input.reference_code);
      if (lookup.schemaMissing) {
        return NextResponse.json({
          ok: false,
          message: 'Appointment modification requires running the latest database migration.',
        });
      }
      if (!lookup.normalizedInput) {
        return NextResponse.json({
          ok: false,
          message: 'Please provide your 5-digit appointment reference number, like 48291.',
        });
      }

      const existing = lookup.row;
      if (!existing || !verifyCallerPhone(existing.customer_phone, input.phone)) {
        return NextResponse.json({
          ok: false,
          message:
            'I could not verify that appointment reference number and registered phone number. No changes were made.',
        });
      }

      const refDisplay = existing.reference_code ?? lookup.normalizedInput;

      if (existing.status === 'cancelled') {
        return NextResponse.json({
          ok: false,
          message: `Appointment ${refDisplay} is already cancelled and cannot be modified. Would you like to book a new appointment instead?`,
        });
      }

      if (existing.status === 'completed') {
        return NextResponse.json({
          ok: false,
          message: `Appointment ${refDisplay} is already marked completed and cannot be modified.`,
        });
      }

      const directory = await loadClinicDirectory(agent.user_id);
      const timezone = directory.clinic?.timezone || agent.timezone || 'Asia/Karachi';
      const prevHistory: AppointmentModification[] = Array.isArray(existing.modification_history)
        ? existing.modification_history
        : [];
      const previousSnapshot = {
        doctor_name: existing.doctor_name || existing.requested_doctor,
        doctor_id: existing.doctor_id,
        service: existing.service,
        requested_time: existing.requested_time,
        scheduled_at: existing.scheduled_at,
        status: existing.status,
      };

      // Cancellation path (preserves reference_code & original details in history)
      if (input.cancel) {
        const historyEntry: AppointmentModification = {
          changed_at: new Date().toISOString(),
          actor: 'voice_agent',
          action: 'cancelled',
          previous: previousSnapshot,
          updated: { ...previousSnapshot, status: 'cancelled' },
          note: input.reason || 'Cancelled by verified caller via voice agent',
        };

        const { data: cancelledRow, error: cancelErr } = await supabaseAdmin
          .from('appointments')
          .update({
            status: 'cancelled',
            modification_history: [...prevHistory, historyEntry],
            updated_at: new Date().toISOString(),
          })
          .eq('id', existing.id)
          .eq('user_id', agent.user_id)
          .select('id, reference_code, status')
          .single();

        if (cancelErr) throw cancelErr;

        return NextResponse.json({
          ok: true,
          appointment_id: cancelledRow.id,
          reference_code: cancelledRow.reference_code ?? refDisplay,
          status: 'cancelled',
          message: `Success: appointment ${cancelledRow.reference_code ?? refDisplay} has been cancelled.`,
        });
      }

      // Modification path: validate ALL requested changes BEFORE executing a single atomic update
      const targetServiceInput = input.new_service.trim() || existing.service || '';
      const serviceMatch = matchClinicService(targetServiceInput, directory.services, directory.doctors);
      if (!serviceMatch.ok) {
        return NextResponse.json({ ok: false, message: serviceMatch.message });
      }
      const resolvedService = serviceMatch.label || targetServiceInput || 'Clinic consultation';

      const targetDoctorInput =
        input.new_doctor.trim() || existing.doctor_name || existing.requested_doctor || '';
      const doctorMatch = matchClinicDoctor(targetDoctorInput, directory.doctors);
      if (!doctorMatch.ok) {
        return NextResponse.json({ ok: false, message: doctorMatch.message });
      }
      const canonicalDoctor = doctorMatch.doctor;
      const doctorName = canonicalDoctor?.name ?? targetDoctorInput;

      // Strictly verify the chosen doctor offers the required service/specialization
      if (canonicalDoctor) {
        const compat = doctorOffersService(canonicalDoctor, resolvedService, directory.services);
        if (!compat.ok) {
          return NextResponse.json({ ok: false, message: compat.message });
        }
      }

      const currentDateTime = extractDateAndTime(existing.requested_time, existing.scheduled_at, timezone);
      const effectiveDate =
        (input.new_date.trim() ? resolveDateInput(input.new_date.trim(), timezone) : null) ||
        currentDateTime?.date ||
        '';
      const effectiveTime =
        (input.new_time.trim() ? resolveTimeInput(input.new_time.trim()) : null) ||
        currentDateTime?.time ||
        '';

      if (!effectiveDate || !effectiveTime) {
        return NextResponse.json({
          ok: false,
          message: 'Please provide a valid date and time for rescheduling.',
        });
      }

      const matchedDocService = canonicalDoctor
        ? findDoctorService(canonicalDoctor, resolvedService)
        : null;
      const slotMinutes = resolveSlotDurationMinutes({
        service: serviceMatch.service,
        doctorServiceDuration: matchedDocService?.duration_minutes,
        doctor: canonicalDoctor,
        clinic: directory.clinic,
      });

      const slot = validateSlotRequest({
        date: effectiveDate,
        time: effectiveTime,
        timezone,
        clinicHours: directory.clinic?.opening_hours,
        offDays: directory.clinic?.off_days,
        doctorAvailability: canonicalDoctor?.availability,
        workingDays: canonicalDoctor?.working_days,
        startTime: canonicalDoctor?.start_time,
        endTime: canonicalDoctor?.end_time,
        breakTimes: canonicalDoctor?.break_times,
        slotMinutes,
      });

      // Load active rows for target doctor so we can both detect conflicts and offer real alternatives
      const conflictQuery = supabaseAdmin
        .from('appointments')
        .select('id, scheduled_at, requested_time')
        .eq('user_id', agent.user_id)
        .neq('status', 'cancelled')
        .neq('id', existing.id);

      const { data: existingRows, error: conflictError } = canonicalDoctor
        ? await conflictQuery.or(`doctor_id.eq.${canonicalDoctor.id},requested_doctor.ilike.${doctorName}`)
        : await conflictQuery.ilike('requested_doctor', doctorName);

      if (conflictError) throw conflictError;

      if (!slot.ok) {
        const alt = findAvailableSlotsForDate({
          date: effectiveDate,
          timezone,
          clinicHours: directory.clinic?.opening_hours,
          offDays: directory.clinic?.off_days,
          doctorAvailability: canonicalDoctor?.availability,
          workingDays: canonicalDoctor?.working_days,
          startTime: canonicalDoctor?.start_time,
          endTime: canonicalDoctor?.end_time,
          breakTimes: canonicalDoctor?.break_times,
          slotMinutes,
          maxPerSlot: canonicalDoctor?.max_appointments_per_slot ?? 1,
          existingRows: existingRows ?? [],
          excludeAppointmentId: existing.id,
        });
        const altMsg =
          alt.ok && alt.slots.length > 0
            ? ` Available slots on ${effectiveDate}: ${alt.slots.slice(0, 5).join(', ')}.`
            : '';
        return NextResponse.json({
          ok: false,
          alternative_slots: alt.ok ? alt.slots.slice(0, 5) : [],
          message: `${slot.message}${altMsg}`,
        });
      }

      const hasOverlap = checkSlotOverlap(
        existingRows ?? [],
        slot.slotStartMs,
        slot.slotMinutes,
        timezone,
        existing.id,
        canonicalDoctor?.max_appointments_per_slot ?? 1
      );

      if (hasOverlap) {
        const alt = findAvailableSlotsForDate({
          date: effectiveDate,
          timezone,
          clinicHours: directory.clinic?.opening_hours,
          offDays: directory.clinic?.off_days,
          doctorAvailability: canonicalDoctor?.availability,
          workingDays: canonicalDoctor?.working_days,
          startTime: canonicalDoctor?.start_time,
          endTime: canonicalDoctor?.end_time,
          breakTimes: canonicalDoctor?.break_times,
          slotMinutes,
          maxPerSlot: canonicalDoctor?.max_appointments_per_slot ?? 1,
          existingRows: existingRows ?? [],
          excludeAppointmentId: existing.id,
        });
        const altMsg =
          alt.ok && alt.slots.length > 0
            ? ` Open slots on ${effectiveDate}: ${alt.slots.slice(0, 5).join(', ')}.`
            : ' Please choose another date.';
        return NextResponse.json({
          ok: false,
          alternative_slots: alt.ok ? alt.slots.slice(0, 5) : [],
          message: `That slot (${slot.normalizedTime}) is already taken for ${doctorName}.${altMsg}`,
        });
      }

      const doctorChanged =
        (canonicalDoctor?.id && canonicalDoctor.id !== existing.doctor_id) ||
        doctorName.toLowerCase() !== (existing.doctor_name || existing.requested_doctor || '').toLowerCase();
      const timeChanged = slot.normalizedTime !== (existing.requested_time ?? '');
      const serviceChanged = resolvedService.toLowerCase() !== (existing.service ?? '').toLowerCase();

      if (!doctorChanged && !timeChanged && !serviceChanged) {
        return NextResponse.json({
          ok: true,
          appointment_id: existing.id,
          reference_code: refDisplay,
          status: existing.status,
          doctor: doctorName,
          service: resolvedService,
          requested_time: slot.normalizedTime,
          message: `Appointment ${refDisplay} is already set to ${resolvedService} with ${doctorName} at ${slot.normalizedTime}.`,
        });
      }

      const actionKind: AppointmentModification['action'] =
        Number(doctorChanged) + Number(timeChanged) + Number(serviceChanged) > 1
          ? 'modified'
          : doctorChanged
            ? 'doctor_changed'
            : serviceChanged
              ? 'service_changed'
              : 'rescheduled';

      const newStatus = 'rescheduled' as const;
      const historyEntry: AppointmentModification = {
        changed_at: new Date().toISOString(),
        actor: 'voice_agent',
        action: actionKind,
        previous: previousSnapshot,
        updated: {
          doctor_name: doctorName,
          doctor_id: canonicalDoctor?.id ?? existing.doctor_id,
          service: resolvedService,
          requested_time: slot.normalizedTime,
          scheduled_at: slot.scheduledAtIso,
          status: newStatus,
        },
        note: input.reason || 'Modified by verified caller via voice agent',
      };

      const shouldRequeueWhatsapp = Boolean(existing.whatsapp_consent || directory.clinic?.auto_send_whatsapp);
      const updatePayload = {
        doctor_id: canonicalDoctor?.id ?? existing.doctor_id,
        doctor_name: doctorName,
        requested_doctor: doctorName,
        service: resolvedService,
        requested_time: slot.normalizedTime,
        scheduled_at: slot.scheduledAtIso,
        status: newStatus,
        modification_history: [...prevHistory, historyEntry],
        ...(shouldRequeueWhatsapp && existing.whatsapp_status !== 'sending'
          ? {
              whatsapp_status: 'queued',
              whatsapp_message_id: null,
              whatsapp_error: null,
            }
          : {}),
        updated_at: new Date().toISOString(),
      };

      const { data: updatedRow, error: updateErr } = await supabaseAdmin
        .from('appointments')
        .update(updatePayload)
        .eq('id', existing.id)
        .eq('user_id', agent.user_id)
        .select('id, reference_code, customer_name, customer_phone, service, doctor_name, requested_time, patient_concern, status')
        .single();

      if (updateErr) {
        if (updateErr.code === '23505') {
          return NextResponse.json({
            ok: false,
            message: `That slot (${slot.normalizedTime}) was just booked for ${doctorName}. Please offer another time.`,
          });
        }
        throw updateErr;
      }

      // Notify clinic staff of the verified schedule update
      await notifyClinicStaff({
        clinic: directory.clinic,
        appointment: updatedRow,
      });

      return NextResponse.json({
        ok: true,
        appointment_id: updatedRow.id,
        reference_code: updatedRow.reference_code ?? refDisplay,
        status: updatedRow.status,
        doctor: doctorName,
        service: resolvedService,
        requested_time: slot.normalizedTime,
        message: `Success: appointment ${updatedRow.reference_code ?? refDisplay} updated to ${resolvedService} with ${doctorName} on ${slot.normalizedTime} (status: ${updatedRow.status}).`,
      });
    }

    // -----------------------------------------------------------------------
    // CHECK AVAILABILITY & BOOK NEW APPOINTMENT
    // -----------------------------------------------------------------------
    if (input.action === 'check_availability' || input.action === 'book_appointment') {
      const directory = await loadClinicDirectory(agent.user_id);

      // 1. Validate service against this clinic's configured services (strict tenant boundary)
      const serviceMatch = matchClinicService(input.service, directory.services, directory.doctors);
      if (!serviceMatch.ok) {
        return NextResponse.json({ ok: false, available: false, message: serviceMatch.message });
      }

      // 2. Validate doctor strictly against this clinic's active doctors
      const doctorMatch = matchClinicDoctor(input.doctor, directory.doctors);
      if (!doctorMatch.ok) {
        return NextResponse.json({ ok: false, available: false, message: doctorMatch.message });
      }

      const canonicalDoctor = doctorMatch.doctor;
      const doctorName = canonicalDoctor?.name ?? input.doctor.trim();
      const resolvedService =
        serviceMatch.label ||
        (canonicalDoctor?.specialty ? `${canonicalDoctor.specialty} consultation` : 'Clinic consultation');

      if (canonicalDoctor && serviceMatch.label) {
        const compat = doctorOffersService(canonicalDoctor, resolvedService, directory.services);
        if (!compat.ok) {
          return NextResponse.json({ ok: false, available: false, message: compat.message });
        }
      }

      const timezone = directory.clinic?.timezone || agent.timezone || 'Asia/Karachi';
      const matchedDocService = canonicalDoctor
        ? findDoctorService(canonicalDoctor, resolvedService)
        : null;

      if (canonicalDoctor) {
        if (input.consultation_mode === 'online' && canonicalDoctor.supports_online === false) {
          return NextResponse.json({
            ok: false,
            available: false,
            message: `${doctorName} currently offers in-person consultations only at this clinic.`,
          });
        }
        if (input.consultation_mode === 'in_person' && canonicalDoctor.supports_in_person === false) {
          return NextResponse.json({
            ok: false,
            available: false,
            message: `${doctorName} currently offers online consultations only at this clinic.`,
          });
        }
        if (
          matchedDocService?.mode &&
          matchedDocService.mode !== 'both' &&
          matchedDocService.mode !== input.consultation_mode
        ) {
          const onlyLabel = matchedDocService.mode === 'in_person' ? 'in-person' : 'online';
          return NextResponse.json({
            ok: false,
            available: false,
            message: `${matchedDocService.name} with ${doctorName} is available ${onlyLabel} only.`,
          });
        }
      }

      const slotMinutes = resolveSlotDurationMinutes({
        service: serviceMatch.service,
        doctorServiceDuration: matchedDocService?.duration_minutes,
        doctor: canonicalDoctor,
        clinic: directory.clinic,
      });

      // 3. Resolve relative dates ("tomorrow", "Friday") & 12h times ("4 PM"), then validate slot
      const resolvedDate = resolveDateInput(input.date, timezone);
      const resolvedTime = resolveTimeInput(input.time);
      if (!resolvedDate || !resolvedTime) {
        return NextResponse.json({
          ok: false,
          available: false,
          message: 'Please provide a valid date (like YYYY-MM-DD, tomorrow, or Friday) and time (like 16:00 or 4 PM).',
        });
      }

      const slot = validateSlotRequest({
        date: resolvedDate,
        time: resolvedTime,
        timezone,
        clinicHours: directory.clinic?.opening_hours,
        offDays: directory.clinic?.off_days,
        doctorAvailability: canonicalDoctor?.availability,
        workingDays: canonicalDoctor?.working_days,
        startTime: canonicalDoctor?.start_time,
        endTime: canonicalDoctor?.end_time,
        breakTimes: canonicalDoctor?.break_times,
        slotMinutes,
      });

      if (!slot.ok) {
        return NextResponse.json({ ok: false, available: false, message: slot.message });
      }

      const resolvedFee = canonicalDoctor
        ? resolveDoctorFee({
            doctor: canonicalDoctor,
            clinicServices: directory.services,
            serviceName: resolvedService,
            visitType: input.visit_type,
            consultationMode: input.consultation_mode,
          })
        : null;

      let excludeId: string | undefined;
      if (input.action === 'check_availability' && input.exclude_reference_code) {
        const ownLookup = await findTenantAppointmentByReference(agent.user_id, input.exclude_reference_code);
        excludeId = ownLookup.row?.id;
      }

      // 4. Check tenant-scoped appointment conflicts for this doctor
      const query = supabaseAdmin
        .from('appointments')
        .select('id, reference_code, customer_phone, status, created_at, scheduled_at, requested_time')
        .eq('user_id', agent.user_id)
        .neq('status', 'cancelled');

      const { data: existingRows, error: conflictError } = canonicalDoctor
        ? await query.or(`doctor_id.eq.${canonicalDoctor.id},requested_doctor.ilike.${doctorName}`)
        : await query.ilike('requested_doctor', doctorName);

      if (conflictError) throw conflictError;

      const hasOverlap = checkSlotOverlap(
        existingRows ?? [],
        slot.slotStartMs,
        slot.slotMinutes,
        timezone,
        excludeId,
        canonicalDoctor?.max_appointments_per_slot ?? 1
      );

      if (input.action === 'check_availability') {
        const feeNote =
          resolvedFee?.configured && resolvedFee.formatted
            ? ` Consultation fee: ${resolvedFee.formatted}.`
            : '';
        let altSlots: string[] = [];
        if (hasOverlap) {
          const alt = findAvailableSlotsForDate({
            date: resolvedDate,
            timezone,
            clinicHours: directory.clinic?.opening_hours,
            offDays: directory.clinic?.off_days,
            doctorAvailability: canonicalDoctor?.availability,
            workingDays: canonicalDoctor?.working_days,
            startTime: canonicalDoctor?.start_time,
            endTime: canonicalDoctor?.end_time,
            breakTimes: canonicalDoctor?.break_times,
            slotMinutes: slot.slotMinutes,
            maxPerSlot: canonicalDoctor?.max_appointments_per_slot ?? 1,
            existingRows: existingRows ?? [],
            excludeAppointmentId: excludeId,
          });
          if (alt.ok) altSlots = alt.slots.slice(0, 5);
        }
        return NextResponse.json({
          ok: true,
          available: !hasOverlap,
          slot_minutes: slot.slotMinutes,
          doctor: doctorName,
          service: resolvedService,
          date: resolvedDate,
          time: resolvedTime,
          visit_type: input.visit_type,
          consultation_mode: input.consultation_mode,
          quoted_fee: resolvedFee?.configured ? resolvedFee.formatted : null,
          alternative_slots: altSlots,
          message: hasOverlap
            ? altSlots.length > 0
              ? `That slot (${slot.normalizedTime}) is already booked with ${doctorName}. Available times on ${resolvedDate}: ${altSlots.join(', ')}.`
              : `That slot (${slot.normalizedTime}) is already booked with ${doctorName} and no other slots remain on ${resolvedDate}. Offer another day.`
            : `Available (${slot.slotMinutes}-minute ${input.consultation_mode === 'online' ? 'online' : 'in-person'} slot with ${doctorName} on ${resolvedDate} at ${resolvedTime}).${feeNote}`,
        });
      }

      const normPhone = normalizePhone(input.phone);

      // Idempotency guard: if the exact same caller already booked this doctor + slot within the last 5 minutes,
      // return the existing confirmed booking instead of falsely failing a duplicate tool call.
      if (hasOverlap) {
        const fiveMinAgoMs = Date.now() - 5 * 60 * 1000;
        const duplicateOwn = (existingRows ?? []).find((row) => {
          const createdMs = row.created_at ? Date.parse(row.created_at) : 0;
          const sameSlot =
            row.requested_time === slot.normalizedTime ||
            (row.scheduled_at && Math.abs(Date.parse(row.scheduled_at) - slot.slotStartMs) < 60_000);
          return sameSlot && createdMs >= fiveMinAgoMs && verifyCallerPhone(row.customer_phone, normPhone);
        });
        if (duplicateOwn) {
          const existingRef = duplicateOwn.reference_code || '';
          return NextResponse.json({
            ok: true,
            idempotent: true,
            appointment_id: duplicateOwn.id,
            reference_code: existingRef,
            status: duplicateOwn.status || 'confirmed',
            service: resolvedService,
            doctor: doctorName,
            requested_time: slot.normalizedTime,
            message: `Already confirmed: your appointment with ${doctorName} on ${slot.normalizedTime} is booked.${existingRef ? ` Your 5-digit reference number is ${existingRef}.` : ''}`,
          });
        }
        return NextResponse.json({
          ok: false,
          message: `That slot (${slot.normalizedTime}) is already taken for ${doctorName}. Please offer another available time.`,
        });
      }

      // 5. Persist appointment strictly under agent.user_id with clinic-unique 5-digit reference_code
      const shouldQueueWhatsapp = Boolean(input.whatsapp_requested || directory.clinic?.auto_send_whatsapp);
      const quotedFee = resolvedFee?.configured ? resolvedFee.formatted : null;
      const fiveDigitCode = await allocateUniqueFiveDigitCode(agent.user_id);
      const baseInsert = {
        user_id: agent.user_id,
        agent_id: agent.id,
        reference_code: fiveDigitCode,
        doctor_id: canonicalDoctor?.id ?? null,
        doctor_name: doctorName,
        customer_name: input.name,
        customer_phone: normPhone,
        requested_doctor: doctorName,
        requested_time: slot.normalizedTime,
        scheduled_at: slot.scheduledAtIso,
        patient_concern: input.reason || resolvedService,
        service: resolvedService,
        status: 'confirmed' as const,
        booking_source: 'ai_voice_call' as const,
        visit_type: input.visit_type,
        consultation_mode: input.consultation_mode,
        quoted_fee: quotedFee,
        whatsapp_consent: Boolean(input.whatsapp_requested),
        whatsapp_status: shouldQueueWhatsapp ? 'queued' : 'not_requested',
        call_summary: [
          `Service: ${resolvedService}`,
          `Requested doctor: ${doctorName}`,
          `Visit type: ${input.visit_type === 'followup' ? 'Follow-up' : 'Initial consultation'}`,
          `Mode: ${input.consultation_mode === 'online' ? 'Online' : 'In-person'}`,
          quotedFee ? `Fee: ${quotedFee}` : null,
          `Duration: ${slot.slotMinutes} minutes`,
          `Concern: ${input.reason || resolvedService}`,
          `Scheduled time: ${slot.normalizedTime}`,
          'Booked via LiveKit voice worker',
        ]
          .filter(Boolean)
          .join('\n'),
      };

      const { data: appt, error: insertError } = await supabaseAdmin
        .from('appointments')
        .insert(baseInsert)
        .select('id, reference_code, customer_name, customer_phone, service, doctor_name, requested_time, patient_concern, status, whatsapp_status')
        .single();

      let savedAppt: {
        id: string;
        reference_code?: string | null;
        customer_name: string | null;
        customer_phone: string | null;
        service: string | null;
        doctor_name: string | null;
        requested_time: string | null;
        patient_concern: string | null;
        status: string;
        whatsapp_status?: string;
      } | null = appt;

      if (insertError) {
        if (insertError.code === '23505') {
          const isRefCollision = /reference_code/i.test(String(insertError.message || insertError.details || ''));
          if (isRefCollision) {
            const retryCode = await allocateUniqueFiveDigitCode(agent.user_id);
            const retryRes = await supabaseAdmin
              .from('appointments')
              .insert({ ...baseInsert, reference_code: retryCode })
              .select('id, reference_code, customer_name, customer_phone, service, doctor_name, requested_time, patient_concern, status, whatsapp_status')
              .single();
            if (retryRes.error) throw retryRes.error;
            savedAppt = retryRes.data;
          } else {
            return NextResponse.json({
              ok: false,
              message: 'Failed: slot already taken.',
            });
          }
        } else if (isMissingColumnError(insertError)) {
          // Fallback 1: migration 011 (visit_type, consultation_mode, quoted_fee) not yet applied
          const { visit_type: _vt, consultation_mode: _cm, quoted_fee: _qf, ...insertWithout011 } = baseInsert;
          const fallback011 = await supabaseAdmin
            .from('appointments')
            .insert(insertWithout011)
            .select('id, reference_code, customer_name, customer_phone, service, doctor_name, requested_time, patient_concern, status, whatsapp_status')
            .single();
          if (!fallback011.error) {
            savedAppt = fallback011.data;
          } else if (isMissingColumnError(fallback011.error)) {
            const { booking_source: _bs, ...fallbackInsert } = insertWithout011;
            const fallback = await supabaseAdmin
              .from('appointments')
              .insert(fallbackInsert)
              .select('id, reference_code, customer_name, customer_phone, service, doctor_name, requested_time, patient_concern, status, whatsapp_status')
              .single();
            if (fallback.error && isMissingColumnError(fallback.error)) {
              const { reference_code: _rc, ...legacyInsert } = fallbackInsert;
              const legacyFallback = await supabaseAdmin
                .from('appointments')
                .insert(legacyInsert)
                .select('id, customer_name, customer_phone, service, doctor_name, requested_time, patient_concern, status')
                .single();
              if (legacyFallback.error) throw legacyFallback.error;
              savedAppt = legacyFallback.data;
            } else if (fallback.error) {
              throw fallback.error;
            } else {
              savedAppt = fallback.data;
            }
          } else {
            throw fallback011.error;
          }
        } else {
          throw insertError;
        }
      }

      if (!savedAppt) throw new Error('Failed to save appointment');
      const referenceCode = savedAppt.reference_code || fiveDigitCode;

      // 6. Notify designated clinic staff ONLY after database creation succeeded
      const staffNotify = await notifyClinicStaff({
        clinic: directory.clinic,
        appointment: { ...savedAppt, reference_code: referenceCode },
      });

      return NextResponse.json({
        ok: true,
        appointment_id: savedAppt.id,
        reference_code: referenceCode,
        status: savedAppt.status,
        service: resolvedService,
        doctor: doctorName,
        requested_time: slot.normalizedTime,
        whatsapp_queued: shouldQueueWhatsapp,
        whatsapp_configured: whatsappConfigured(),
        staff_notified: staffNotify.whatsappSent || staffNotify.webhookSent,
        message: `Success: appointment booked and confirmed. Your 5-digit appointment reference number is ${referenceCode}. Read each digit clearly to the caller so they can easily remember it for any future changes.${shouldQueueWhatsapp ? (whatsappConfigured() ? ' Their WhatsApp confirmation is queued and will be sent automatically right after this call ends.' : ' WhatsApp confirmation was requested, though automatic WhatsApp API is not yet enabled for this clinic.') : ''}`,
      });
    }

    // -----------------------------------------------------------------------
    // RECORD WHATSAPP CONFIRMATION REQUEST (QUEUED FOR POST-CALL DISPATCH)
    // -----------------------------------------------------------------------
    if (input.action === 'request_whatsapp_confirmation' || input.action === 'send_whatsapp_confirmation') {
      const normalizedRef = input.reference_code ? normalizeReferenceCode(input.reference_code) : null;
      const normPhone = input.phone ? normalizePhone(input.phone) : '';
      let target: { id: string; reference_code?: string | null; status: string; whatsapp_status: string } | null = null;

      if (input.action === 'request_whatsapp_confirmation' && input.appointment_id) {
        const { data } = await supabaseAdmin
          .from('appointments')
          .select('id, reference_code, status, whatsapp_status')
          .eq('user_id', agent.user_id)
          .eq('id', input.appointment_id)
          .maybeSingle();
        target = data;
      }

      if (!target && input.reference_code) {
        const refLookup = await findTenantAppointmentByReference(agent.user_id, input.reference_code);
        if (refLookup.row) {
          target = {
            id: refLookup.row.id,
            reference_code: refLookup.row.reference_code,
            status: refLookup.row.status,
            whatsapp_status: refLookup.row.whatsapp_status,
          };
        }
      }

      if (!target && normPhone) {
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        const { data } = await supabaseAdmin
          .from('appointments')
          .select('id, reference_code, status, whatsapp_status')
          .eq('user_id', agent.user_id)
          .eq('agent_id', agent.id)
          .eq('customer_phone', normPhone)
          .in('status', ['confirmed', 'rescheduled'])
          .gte('created_at', oneHourAgo)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        target = data;
      }

      if (!target) {
        return NextResponse.json({
          ok: false,
          message: 'No confirmed appointment was found yet to send on WhatsApp. Please confirm the booking first.',
        });
      }

      if (!['confirmed', 'rescheduled'].includes(target.status)) {
        return NextResponse.json({
          ok: false,
          message: 'The appointment is not confirmed yet, so WhatsApp confirmation cannot be queued.',
        });
      }

      const alreadySent = ['sending', 'accepted', 'sent', 'delivered', 'read'].includes(target.whatsapp_status);
      const nextStatus = alreadySent ? target.whatsapp_status : 'queued';

      const { error: queueErr } = await supabaseAdmin
        .from('appointments')
        .update({
          whatsapp_consent: true,
          ...(alreadySent ? {} : { whatsapp_status: nextStatus, whatsapp_error: null }),
          updated_at: new Date().toISOString(),
        })
        .eq('id', target.id)
        .eq('user_id', agent.user_id);

      if (queueErr) throw queueErr;

      const configured = whatsappConfigured();
      return NextResponse.json({
        ok: true,
        appointment_id: target.id,
        reference_code: target.reference_code ?? normalizedRef,
        whatsapp_status: nextStatus,
        whatsapp_configured: configured,
        message: alreadySent
          ? 'Your WhatsApp confirmation has already been dispatched for this appointment.'
          : configured
            ? 'WhatsApp confirmation is queued and will be sent automatically right after this call ends.'
            : 'I have noted your request for WhatsApp confirmation, though automated WhatsApp delivery is not yet connected for this clinic so our staff will follow up if needed.',
      });
    }

    // -----------------------------------------------------------------------
    // POST-CALL BACKEND DISPATCH (triggered reliably by LiveKit worker on call end)
    // 1. Saves call transcript & metrics to `conversations` (+ CRM lead if booked)
    // 2. Links `conversation_id` onto appointments created/updated in this call
    // 3. Dispatches queued/auto-send WhatsApp confirmations idempotently
    // -----------------------------------------------------------------------
    if (input.action === 'call_ended') {
      const directory = await loadClinicDirectory(agent.user_id);
      const clinicAutoSend = Boolean(directory.clinic?.auto_send_whatsapp);

      const candidateMap = new Map<
        string,
        {
          id: string;
          reference_code?: string | null;
          status: string;
          whatsapp_consent: boolean;
          whatsapp_status: string;
          customer_name?: string | null;
          customer_phone?: string | null;
          conversation_id?: string | null;
        }
      >();

      if (input.appointment_ids.length > 0) {
        const { data } = await supabaseAdmin
          .from('appointments')
          .select('id, reference_code, status, whatsapp_consent, whatsapp_status, customer_name, customer_phone, conversation_id')
          .eq('user_id', agent.user_id)
          .in('id', input.appointment_ids);
        for (const row of data ?? []) candidateMap.set(row.id, row);
      }

      const normalizedRefs = input.reference_codes
        .map((c) => normalizeReferenceCode(c) ?? normalizeLegacyReferenceCode(c))
        .filter((c): c is string => Boolean(c));

      if (normalizedRefs.length > 0) {
        const { data } = await supabaseAdmin
          .from('appointments')
          .select('id, reference_code, status, whatsapp_consent, whatsapp_status, customer_name, customer_phone, conversation_id')
          .eq('user_id', agent.user_id)
          .in('reference_code', normalizedRefs);
        for (const row of data ?? []) candidateMap.set(row.id, row);
      }

      // 1. Persist conversation record for LiveKit calls (idempotent on room_name / call_sid)
      let conversationId: string | null = null;
      const normalizedTranscript = input.transcript
        .map((t) => {
          const text = t.content.trim();
          if (!text) return null;
          const isAgent = t.role === 'assistant' || t.role === 'agent';
          return {
            role: isAgent ? 'assistant' : 'user',
            content: text,
            speaker: isAgent ? 'agent' : 'caller',
            text,
          };
        })
        .filter((t): t is { role: string; content: string; speaker: string; text: string } => Boolean(t));

      const hasMeaningfulCall =
        normalizedTranscript.length > 0 ||
        candidateMap.size > 0 ||
        (typeof input.duration_seconds === 'number' && input.duration_seconds >= 3);

      if (hasMeaningfulCall) {
        const callSid = input.room_name.trim() || null;
        if (callSid) {
          const { data: existingConv } = await supabaseAdmin
            .from('conversations')
            .select('id')
            .eq('user_id', agent.user_id)
            .eq('call_sid', callSid)
            .maybeSingle();
          if (existingConv?.id) {
            conversationId = existingConv.id;
          }
        }

        if (!conversationId) {
          const apptsList = Array.from(candidateMap.values());
          const hasConfirmed = apptsList.some((a) => a.status === 'confirmed');
          const hasRescheduled = apptsList.some((a) => a.status === 'rescheduled');
          const hasCancelled = apptsList.some((a) => a.status === 'cancelled');
          const allText = normalizedTranscript.map((t) => t.content).join(' ').toLowerCase();

          const intent = hasConfirmed
            ? 'appointment_booking'
            : hasRescheduled
              ? 'appointment_reschedule'
              : hasCancelled
                ? 'appointment_cancellation'
                : /fee|charge|cost|price|fees|کتنی/i.test(allText)
                  ? 'fee_inquiry'
                  : 'clinic_inquiry';

          const sentiment =
            hasConfirmed || hasRescheduled
              ? 'positive'
              : hasCancelled
                ? 'neutral'
                : 'neutral';

          const leadScore = hasConfirmed
            ? 92
            : hasRescheduled
              ? 82
              : normalizedTranscript.some((t) => t.role === 'user')
                ? 62
                : 35;

          const { data: createdConv, error: convErr } = await supabaseAdmin
            .from('conversations')
            .insert({
              user_id: agent.user_id,
              agent_id: agent.id,
              call_sid: callSid,
              transcript: normalizedTranscript,
              duration_seconds: input.duration_seconds ?? null,
              sentiment,
              lead_score: leadScore,
              intent,
              status: 'completed',
            })
            .select('id')
            .single();

          if (!convErr && createdConv?.id) {
            conversationId = createdConv.id;

            // Link conversation_id to call appointments & record CRM lead if patient details exist
            for (const appt of apptsList) {
              if (!appt.conversation_id) {
                await supabaseAdmin
                  .from('appointments')
                  .update({ conversation_id: conversationId })
                  .eq('id', appt.id)
                  .eq('user_id', agent.user_id);
              }
            }

            const firstLeadAppt = apptsList.find((a) => a.customer_phone || a.customer_name);
            if (firstLeadAppt) {
              await supabaseAdmin.from('leads').insert({
                user_id: agent.user_id,
                agent_id: agent.id,
                conversation_id: conversationId,
                name: firstLeadAppt.customer_name ?? null,
                phone: firstLeadAppt.customer_phone ?? null,
                lead_score: leadScore,
                status: hasConfirmed || hasRescheduled ? 'qualified' : 'new',
              });
            }
          }
        }
      }

      // 2. Dispatch post-call WhatsApp confirmations for confirmed/rescheduled bookings
      const processed: Array<{
        appointment_id: string;
        reference_code: string | null;
        sent: boolean;
        skipped?: boolean;
        status: string;
        error?: string | null;
      }> = [];

      for (const appt of candidateMap.values()) {
        if (!['confirmed', 'rescheduled'].includes(appt.status)) continue;
        const shouldSend = Boolean(
          appt.whatsapp_consent || clinicAutoSend || appt.whatsapp_status === 'queued'
        );
        if (!shouldSend) {
          processed.push({
            appointment_id: appt.id,
            reference_code: appt.reference_code ?? null,
            sent: false,
            skipped: true,
            status: appt.whatsapp_status,
          });
          continue;
        }
        try {
          const result = await sendAppointmentConfirmation(appt.id, agent.user_id, {
            postCall: true,
          });
          processed.push({
            appointment_id: appt.id,
            reference_code: appt.reference_code ?? null,
            sent: result.sent,
            skipped: result.skipped,
            status: result.status,
            error: result.error ?? null,
          });
        } catch (err) {
          processed.push({
            appointment_id: appt.id,
            reference_code: appt.reference_code ?? null,
            sent: false,
            status: 'failed',
            error: err instanceof Error ? err.message : 'WhatsApp dispatch error',
          });
        }
      }

      return NextResponse.json({
        ok: true,
        conversation_id: conversationId,
        processed,
      });
    }

    return NextResponse.json({ ok: false, message: 'Unsupported action.' }, { status: 400 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
