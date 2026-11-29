import { z } from 'zod';

const terms = z.array(z.string().trim().min(1).max(80)).max(30);
const feeNumber = z.number().min(0).max(10_000_000).nullable().optional().default(null);
const timeHHMM = z
  .string()
  .trim()
  .refine(
    (v) => v === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
    'Enter time in 24-hour HH:MM format, e.g. 09:00 or 17:30'
  );

export const doctorServiceFeeSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(2).max(120),
  fee: feeNumber,
  followup_fee: feeNumber,
  duration_minutes: z.number().int().min(5).max(180).nullable().optional().default(null),
  mode: z.enum(['both', 'in_person', 'online']).optional().default('both'),
});

export const doctorSchema = z.object({
  // Required fields
  name: z.string().trim().min(2, 'Doctor name must be at least 2 characters').max(120),
  specialty: z.string().trim().min(2, 'Primary specialization is required').max(160),

  // Optional basic & professional info
  title: z.string().trim().max(120).optional().default(''),
  additional_specialties: z.array(z.string().trim().min(1).max(100)).max(15).optional().default([]),
  qualifications: z.string().trim().max(500).optional().default(''),
  certifications: z.string().trim().max(500).optional().default(''),
  experience_years: z.number().int().min(0).max(80).optional().default(0),
  description: z.string().trim().max(2000).optional().default(''),
  photo_url: z
    .string()
    .max(250000)
    .refine(
      value => /^https:\/\/.+/i.test(value) || /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(value),
      'Upload a valid image or enter an HTTPS photo URL'
    )
    .nullable()
    .optional(),
  languages: terms.optional().default([]),
  concern_keywords: terms.optional().default([]),

  // Optional pricing & services
  fee_currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3,5}$/, 'Use a valid currency code like PKR, USD, AED, GBP')
    .optional()
    .default('PKR'),
  initial_consultation_fee: feeNumber,
  followup_fee: feeNumber,
  online_consultation_fee: feeNumber,
  services_offered: z.array(doctorServiceFeeSchema).max(40).optional().default([]),
  consultation_fee: z.string().trim().max(80).optional().default(''),

  // Optional availability & modes
  availability: z.string().trim().max(500).optional().default(''),
  working_days: z
    .array(z.enum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']))
    .max(7)
    .optional()
    .default([]),
  start_time: timeHHMM.optional().default(''),
  end_time: timeHHMM.optional().default(''),
  break_times: z.string().trim().max(200).optional().default(''),
  supports_in_person: z.boolean().optional().default(true),
  supports_online: z.boolean().optional().default(false),

  // Optional booking rules
  slot_duration_minutes: z.number().int().min(5).max(180).nullable().optional().default(null),
  max_appointments_per_slot: z.number().int().min(1).max(20).optional().default(1),
  followup_rules: z.string().trim().max(500).optional().default(''),
  cancellation_policy: z.string().trim().max(500).optional().default(''),
  booking_restrictions: z.string().trim().max(500).optional().default(''),

  is_active: z.boolean().optional().default(true),
});
