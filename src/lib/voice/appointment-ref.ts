import { randomInt } from 'crypto';
import { safeEqual } from '@/lib/security';
import type { ClinicService, PublicDoctor } from '@/types/database';

const SPOKEN_DIGITS: Record<string, string> = {
  zero: '0',
  oh: '0',
  o: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
};

/**
 * Converts Urdu/Persian (۰-۹) and Arabic-Indic (٠-٩) digits to ASCII 0-9.
 */
export function normalizeUnicodeDigits(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}

function replaceSpokenDigits(raw: string): string {
  return raw.replace(
    /\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/gi,
    (word) => SPOKEN_DIGITS[word.toLowerCase()] ?? word
  );
}

/**
 * Normalize spoken or typed 5-digit numeric appointment reference numbers.
 * Examples:
 *  - "48291" -> "48291"
 *  - "48 291" / "#48291" / "4-8-2-9-1" -> "48291"
 *  - "۴۸۲۹۱" -> "48291"
 *  - "four eight two nine one" -> "48291"
 *  - Legacy "APT-2026-00125" -> returns null here (handled via normalizeLegacyReferenceCode)
 */
export function normalizeReferenceCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const ascii = replaceSpokenDigits(normalizeUnicodeDigits(raw)).trim();
  if (!ascii) return null;

  // Reject strings that clearly contain legacy APT-YYYY-NNNNN format so legacy helper handles them explicitly
  if (/^a\s*p\s*t/i.test(ascii)) {
    return null;
  }

  // Strip common verbal wrappers like "ref", "number", "#", spaces, dashes
  const stripped = ascii
    .replace(/\b(?:ref(?:erence)?|appointment|booking|code|number|no|id)\b/gi, ' ')
    .replace(/[#:\-–—.,\s]+/g, '');

  if (/^\d{5}$/.test(stripped)) {
    return stripped;
  }

  // If the string contains a single isolated 5-digit token (e.g. "my code is 48291")
  const match = /\b(\d{5})\b/.exec(ascii.replace(/[-–—]/g, ''));
  if (match) {
    return match[1];
  }

  return null;
}

/**
 * Backward-compatible parser for historical APT-YYYY-NNNNN reference codes
 * so returning callers with older booking codes can still be verified safely.
 */
export function normalizeLegacyReferenceCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const ascii = replaceSpokenDigits(normalizeUnicodeDigits(raw))
    .toUpperCase()
    .replace(/\bDASH\b/g, ' ')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

  const fullMatch = /^(?:A\s*P\s*T)\s*(\d{4})\s*(\d{1,6})$/.exec(ascii);
  if (fullMatch) {
    return `APT-${fullMatch[1]}-${fullMatch[2].padStart(5, '0')}`;
  }

  const compactMatch = /^APT(\d{4})(\d{1,6})$/.exec(ascii.replace(/\s+/g, ''));
  if (compactMatch) {
    return `APT-${compactMatch[1]}-${compactMatch[2].padStart(5, '0')}`;
  }

  return null;
}

/**
 * Generate a 5-digit numeric reference code (10000..99999) — easy to speak & remember.
 */
export function generateFiveDigitReferenceCode(): string {
  return String(randomInt(10000, 100000));
}

// Keep alias for backward compatibility with any existing imports
export function generateFallbackReferenceCode(): string {
  return generateFiveDigitReferenceCode();
}

/**
 * Canonicalize a phone number into comparable digit form across Pakistan & international formats:
 *  - "+923001234567"      -> "923001234567"
 *  - "03001234567"        -> "923001234567"
 *  - "923001234567"       -> "923001234567"
 *  - "0092 300 1234567"   -> "923001234567"
 *  - "+92 0300 1234567"   -> "923001234567" (strips redundant Pakistani trunk 0 after 92)
 *  - "3001234567"         -> "923001234567" (10-digit Pakistani mobile starting with 3)
 *  - "۰۳۰۰۱۲۳۴۵۶۷"        -> "923001234567" (Urdu / Arabic-Indic numerals)
 */
export function canonicalPhoneDigits(raw: string | null | undefined): string {
  if (!raw) return '';
  const ascii = replaceSpokenDigits(normalizeUnicodeDigits(raw));
  let digits = ascii.replace(/\D/g, '');
  if (!digits) return '';

  // Strip international 00 prefix (e.g. 00923001234567 -> 923001234567)
  if (digits.startsWith('00') && digits.length > 10) {
    digits = digits.slice(2);
  }

  // Strip accidental trunk 0 after Pakistan country code (+92 0300... -> 92300...)
  if (/^9203\d{9}$/.test(digits)) {
    return `92${digits.slice(3)}`;
  }

  // Normalize Pakistani local mobile 03XXXXXXXXX -> 923XXXXXXXXX
  if (/^03\d{9}$/.test(digits)) {
    return `92${digits.slice(1)}`;
  }

  // Normalize 10-digit Pakistani mobile without leading 0 (3XXXXXXXXX -> 923XXXXXXXXX)
  if (/^3\d{9}$/.test(digits)) {
    return `92${digits}`;
  }

  return digits;
}

/**
 * Normalize a caller phone number for clean E.164 storage.
 */
export function normalizePhoneForStorage(raw: string): string {
  const ascii = replaceSpokenDigits(normalizeUnicodeDigits(raw)).trim();
  const compact = ascii.replace(/[\s()-]/g, '');
  const canonical = canonicalPhoneDigits(ascii);

  if (/^923\d{9}$/.test(canonical)) {
    return `+${canonical}`;
  }
  if (/^\+[1-9]\d{7,14}$/.test(compact)) {
    return compact;
  }
  if (/^00[1-9]\d{7,14}$/.test(compact)) {
    return `+${compact.slice(2)}`;
  }
  return ascii;
}

/**
 * Verify caller identity before revealing or modifying an appointment.
 * Reference number alone is never sufficient; caller's registered phone must match.
 */
export function verifyCallerPhone(
  storedPhone: string | null | undefined,
  providedPhone: string | null | undefined
): boolean {
  const stored = canonicalPhoneDigits(storedPhone);
  const provided = canonicalPhoneDigits(providedPhone);
  if (!stored || !provided || stored.length < 7 || provided.length < 7) {
    return false;
  }
  if (safeEqual(stored, provided)) {
    return true;
  }
  // Allow last-10-digit match when one side includes country code and the other omits it
  if (stored.length >= 10 && provided.length >= 10) {
    return safeEqual(stored.slice(-10), provided.slice(-10));
  }
  return false;
}

function normalizeTerms(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'clinic', 'consultation', 'visit', 'checkup', 'treatment'].includes(w));
}

/**
 * Verify whether a clinic doctor offers the requested service or specialization.
 * Prevents assigning a doctor from an unrelated department (e.g., Dentist for Neurosurgery).
 */
export function doctorOffersService(
  doctor: PublicDoctor,
  serviceName: string | null | undefined,
  clinicServices: ClinicService[]
): { ok: true } | { ok: false; message: string } {
  const trimmed = (serviceName ?? '').trim();
  if (!trimmed || /^clinic (?:consultation|visit)$/i.test(trimmed)) {
    return { ok: true };
  }

  const lowerService = trimmed.toLowerCase();
  const matchedConfig = clinicServices.find(
    (s) =>
      s.name.toLowerCase() === lowerService ||
      s.name.toLowerCase().includes(lowerService) ||
      lowerService.includes(s.name.toLowerCase())
  );

  // If the service explicitly restricts eligible doctor_ids, enforce it strictly
  if (matchedConfig?.doctor_ids && matchedConfig.doctor_ids.length > 0) {
    if (matchedConfig.doctor_ids.includes(doctor.id)) {
      return { ok: true };
    }
    return {
      ok: false,
      message: `${doctor.name} (${doctor.specialty}) does not handle ${matchedConfig.name} at this clinic.`,
    };
  }

  // If the doctor explicitly configured this service in services_offered, allow immediately
  const doctorServices = doctor.services_offered ?? [];
  if (
    doctorServices.some((s) => {
      const n = s.name.toLowerCase();
      return n === lowerService || n.includes(lowerService) || lowerService.includes(n);
    })
  ) {
    return { ok: true };
  }

  // Build doctor's capability corpus strictly from their published clinic profile
  const docCorpus = [
    doctor.title ?? '',
    doctor.specialty,
    ...(doctor.additional_specialties ?? []),
    doctor.description,
    ...doctor.concern_keywords,
    ...doctorServices.map((s) => s.name),
  ]
    .join(' ')
    .toLowerCase();

  const serviceTerms = normalizeTerms(
    [trimmed, matchedConfig?.category ?? '', matchedConfig?.description ?? ''].join(' ')
  );

  const hasMatch = serviceTerms.some((term) => {
    const stem = term.length >= 5 ? term.slice(0, 5) : term;
    return docCorpus.includes(term) || docCorpus.includes(stem);
  });

  if (hasMatch || !serviceTerms.length) {
    return { ok: true };
  }

  const synonyms: Array<[RegExp, RegExp]> = [
    [/\b(dental|teeth|tooth|whiten|braces|root\s*canal|scaling)\b/i, /\b(dent|ortho|oral)\w*/i],
    [/\b(skin|acne|eczema|rash|pigment|laser|facial|aesthetic|prp|hair)\b/i, /\b(dermat|skin|aesthet|cosmet|hair)\w*/i],
    [/\b(brain|spine|nerve|neuro|headache|migraine)\b/i, /\b(neuro|spine)\w*/i],
    [/\b(heart|cardio|chest|bp|blood\s*pressure)\b/i, /\b(cardio|heart)\w*/i],
    [/\b(child|kid|baby|pediat|paediat)\b/i, /\b(pediat|paediat|child)\w*/i],
    [/\b(eye|vision|cataract|ophthalm)\b/i, /\b(ophthalm|eye|optom)\w*/i],
    [/\b(bone|joint|knee|fracture|orthop)\b/i, /\b(orthop|bone|joint)\w*/i],
  ];

  for (const [svcRe, docRe] of synonyms) {
    if (svcRe.test(trimmed) && docRe.test(docCorpus)) {
      return { ok: true };
    }
  }

  return {
    ok: false,
    message: `${doctor.name} is a ${doctor.specialty} specialist and does not offer ${trimmed} at this clinic.`,
  };
}
