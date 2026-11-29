import { NextResponse } from 'next/server';
import { apiErrorResponse, requireApiUser, ApiError } from '@/lib/api-helpers';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { doctorSchema } from '@/lib/validations/doctor';
import { buildDoctorAvailabilitySummary, formatFeeAmount } from '@/lib/voice/doctor-fees';
import { z } from 'zod';

function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: string }).code;
  const msg = String((error as { message?: string }).message ?? '');
  return code === '42703' || code === 'PGRST204' || /column .* does not exist|schema cache/i.test(msg);
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireApiUser();
    const { id } = await params;
    if (!z.string().uuid().safeParse(id).success) throw new ApiError('Invalid doctor ID', 422);
    const parsed = doctorSchema.partial().safeParse(await request.json());
    if (!parsed.success) throw new ApiError(parsed.error.issues[0].message, 422);

    const input = parsed.data;
    const syncedConsultationFee =
      input.initial_consultation_fee !== undefined
        ? input.initial_consultation_fee != null
          ? formatFeeAmount(input.initial_consultation_fee, input.fee_currency ?? 'PKR') ?? ''
          : input.consultation_fee ?? ''
        : input.consultation_fee;

    const syncedAvailability =
      input.availability !== undefined
        ? input.availability.trim() ||
          buildDoctorAvailabilitySummary({
            availability: '',
            working_days: input.working_days,
            start_time: input.start_time,
            end_time: input.end_time,
            break_times: input.break_times,
          })
        : undefined;

    const now = new Date().toISOString();
    const updatePayload = {
      ...input,
      ...(syncedConsultationFee !== undefined ? { consultation_fee: syncedConsultationFee } : {}),
      ...(syncedAvailability !== undefined ? { availability: syncedAvailability } : {}),
      updated_at: now,
    };

    const { data, error } = await supabaseAdmin
      .from('doctors')
      .update(updatePayload)
      .eq('id', id)
      .eq('user_id', user.id)
      .select()
      .maybeSingle();

    if (error && isMissingColumnError(error)) {
      const payload008 = {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.specialty !== undefined ? { specialty: input.specialty } : {}),
        ...(input.qualifications !== undefined ? { qualifications: input.qualifications } : {}),
        ...(input.experience_years !== undefined ? { experience_years: input.experience_years } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.photo_url !== undefined ? { photo_url: input.photo_url } : {}),
        ...(syncedAvailability !== undefined ? { availability: syncedAvailability } : {}),
        ...(syncedConsultationFee !== undefined ? { consultation_fee: syncedConsultationFee } : {}),
        ...(input.slot_duration_minutes !== undefined ? { slot_duration_minutes: input.slot_duration_minutes } : {}),
        ...(input.languages !== undefined ? { languages: input.languages } : {}),
        ...(input.concern_keywords !== undefined ? { concern_keywords: input.concern_keywords } : {}),
        ...(input.is_active !== undefined ? { is_active: input.is_active } : {}),
        updated_at: now,
      };
      const fallback008 = await supabaseAdmin
        .from('doctors')
        .update(payload008)
        .eq('id', id)
        .eq('user_id', user.id)
        .select()
        .maybeSingle();
      if (!fallback008.error) {
        if (!fallback008.data) throw new ApiError('Doctor not found', 404);
        return NextResponse.json({
          doctor: fallback008.data,
          warning:
            'Core doctor details saved. Run supabase/011_doctor_profiles_and_fees.sql in Supabase to persist extended fees, service pricing, structured working hours, and booking rules.',
        });
      }
      if (!isMissingColumnError(fallback008.error)) throw fallback008.error;

      const { consultation_fee: _fee, slot_duration_minutes: _dur, ...core } = payload008;
      const fallback = await supabaseAdmin
        .from('doctors')
        .update(core)
        .eq('id', id)
        .eq('user_id', user.id)
        .select()
        .maybeSingle();
      if (fallback.error) throw fallback.error;
      if (!fallback.data) throw new ApiError('Doctor not found', 404);
      return NextResponse.json({ doctor: fallback.data });
    }

    if (error) throw error;
    if (!data) throw new ApiError('Doctor not found', 404);
    return NextResponse.json({ doctor: data });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireApiUser();
    const { id } = await params;
    if (!z.string().uuid().safeParse(id).success) throw new ApiError('Invalid doctor ID', 422);

    const { data, error } = await supabaseAdmin
      .from('doctors')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id)
      .select('id')
      .maybeSingle();

    if (error) throw error;
    if (!data) throw new ApiError('Doctor not found', 404);
    return NextResponse.json({ deleted: true, id: data.id });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
