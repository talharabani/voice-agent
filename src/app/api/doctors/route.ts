import { NextResponse } from 'next/server';
import { apiErrorResponse, requireApiUser, ApiError } from '@/lib/api-helpers';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { doctorSchema } from '@/lib/validations/doctor';
import { buildDoctorAvailabilitySummary, formatFeeAmount } from '@/lib/voice/doctor-fees';

function isMissingColumnError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: string }).code;
  const msg = String((error as { message?: string }).message ?? '');
  return code === '42703' || code === 'PGRST204' || /column .* does not exist|schema cache/i.test(msg);
}

export async function GET() {
  try {
    const user = await requireApiUser();
    const { data, error } = await supabaseAdmin
      .from('doctors')
      .select('*')
      .eq('user_id', user.id)
      .order('name');
    if (error) throw error;
    return NextResponse.json({ doctors: data });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireApiUser();
    const parsed = doctorSchema.safeParse(await request.json());
    if (!parsed.success) throw new ApiError(parsed.error.issues[0].message, 422);
    const { count, error: countError } = await supabaseAdmin
      .from('doctors')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id);
    if (countError) throw countError;
    if ((count ?? 0) >= 100) {
      throw new ApiError('This clinic has reached its 100-doctor directory limit.', 422);
    }

    const input = parsed.data;
    const syncedConsultationFee =
      input.initial_consultation_fee != null
        ? formatFeeAmount(input.initial_consultation_fee, input.fee_currency) ?? input.consultation_fee
        : input.consultation_fee;
    const syncedAvailability =
      input.availability.trim() ||
      buildDoctorAvailabilitySummary({
        availability: '',
        working_days: input.working_days,
        start_time: input.start_time,
        end_time: input.end_time,
        break_times: input.break_times,
      });

    const fullPayload = {
      ...input,
      consultation_fee: syncedConsultationFee,
      availability: syncedAvailability,
      user_id: user.id,
    };

    const { data, error } = await supabaseAdmin
      .from('doctors')
      .insert(fullPayload)
      .select()
      .single();

    if (error && isMissingColumnError(error)) {
      // Fallback 1: migration 011_doctor_profiles_and_fees.sql not yet applied
      const payload008 = {
        user_id: user.id,
        name: input.name,
        specialty: input.specialty,
        qualifications: input.qualifications,
        experience_years: input.experience_years,
        description: input.description,
        photo_url: input.photo_url ?? null,
        availability: syncedAvailability,
        consultation_fee: syncedConsultationFee,
        slot_duration_minutes: input.slot_duration_minutes ?? null,
        languages: input.languages,
        concern_keywords: input.concern_keywords,
        is_active: input.is_active,
      };
      const fallback008 = await supabaseAdmin
        .from('doctors')
        .insert(payload008)
        .select()
        .single();
      if (!fallback008.error) {
        return NextResponse.json(
          {
            doctor: fallback008.data,
            warning:
              'Core doctor details saved. Run supabase/011_doctor_profiles_and_fees.sql in Supabase to persist extended fees, service pricing, structured working hours, and booking rules.',
          },
          { status: 201 }
        );
      }
      if (!isMissingColumnError(fallback008.error)) throw fallback008.error;

      // Fallback 2: migration 008 not applied
      const { consultation_fee: _fee, slot_duration_minutes: _dur, ...core } = payload008;
      const fallback = await supabaseAdmin
        .from('doctors')
        .insert(core)
        .select()
        .single();
      if (fallback.error) throw fallback.error;
      return NextResponse.json({ doctor: fallback.data }, { status: 201 });
    }

    if (error) throw error;
    return NextResponse.json({ doctor: data }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
