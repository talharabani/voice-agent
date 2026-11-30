const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { load } = require('./helpers/load-ts.cjs');

const {
  normalizeReferenceCode,
  normalizeLegacyReferenceCode,
  generateFiveDigitReferenceCode,
  canonicalPhoneDigits,
  normalizePhoneForStorage,
  verifyCallerPhone,
  doctorOffersService,
} = load('src/lib/voice/appointment-ref.ts', { crypto });

const {
  findAvailableSlotsForDate,
  validateSlotRequest,
  matchClinicService,
  resolveDateInput,
  resolveTimeInput,
} = load('src/lib/voice/slot-utils.ts');

const DOCTORS = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Dr. Ahmed',
    specialty: 'Dentist',
    qualifications: 'BDS',
    experience_years: 8,
    description: 'Dental check-up, scaling, teeth whitening, root canal',
    photo_url: null,
    availability: 'Mon-Sat: 10:00 to 19:00',
    consultation_fee: 'Rs. 2,000',
    slot_duration_minutes: 30,
    languages: ['English', 'Urdu'],
    concern_keywords: ['teeth', 'toothache', 'whitening', 'dental'],
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Dr. Sarah',
    specialty: 'Dermatologist',
    qualifications: 'MBBS, FCPS',
    experience_years: 10,
    description: 'Skin care, acne treatment, laser, hair PRP',
    photo_url: null,
    availability: 'Mon-Sat: 11:00 to 18:00',
    consultation_fee: 'Rs. 3,000',
    slot_duration_minutes: 30,
    languages: ['English', 'Urdu'],
    concern_keywords: ['skin', 'acne', 'hair', 'prp', 'laser'],
  },
];

const SERVICES = [
  {
    id: 'svc-dental',
    name: 'Dental Consultation',
    category: 'Dental',
    description: 'Dental exam and teeth whitening',
    fee: 'Rs. 2,000',
    duration_minutes: 30,
    doctor_ids: [],
  },
  {
    id: 'svc-prp',
    name: 'Hair PRP Treatment',
    category: 'Dermatology',
    description: 'Hair thinning and regrowth therapy',
    fee: 'Rs. 8,000',
    duration_minutes: 45,
    doctor_ids: ['22222222-2222-4222-8222-222222222222'],
  },
];

test('normalizeReferenceCode handles 5-digit spoken, spaced, Unicode, and legacy reference variations', () => {
  assert.equal(normalizeReferenceCode('48291'), '48291');
  assert.equal(normalizeReferenceCode('48 291'), '48291');
  assert.equal(normalizeReferenceCode('#48291'), '48291');
  assert.equal(normalizeReferenceCode('4-8-2-9-1'), '48291');
  assert.equal(normalizeReferenceCode('۴۸۲۹۱'), '48291');
  assert.equal(normalizeReferenceCode('four eight two nine one'), '48291');
  assert.equal(normalizeReferenceCode('my appointment number is 73104'), '73104');
  assert.equal(normalizeReferenceCode('APT-2026-00125'), null);
  assert.equal(normalizeLegacyReferenceCode('APT-2026-00125'), 'APT-2026-00125');
  assert.equal(normalizeLegacyReferenceCode('apt 2026 125'), 'APT-2026-00125');
  assert.match(generateFiveDigitReferenceCode(), /^\d{5}$/);
});

test('verifyCallerPhone requires matching registered phone and normalizes local, trunk-zero, Unicode, and E.164 formats', () => {
  assert.equal(canonicalPhoneDigits('0300-1234567'), '923001234567');
  assert.equal(canonicalPhoneDigits('+92 300 1234567'), '923001234567');
  assert.equal(canonicalPhoneDigits('923001234567'), '923001234567');
  assert.equal(canonicalPhoneDigits('+92 0300 1234567'), '923001234567');
  assert.equal(canonicalPhoneDigits('۰۳۰۰۱۲۳۴۵۶۷'), '923001234567');
  assert.equal(normalizePhoneForStorage('+92 0300 1234567'), '+923001234567');
  assert.equal(verifyCallerPhone('+923001234567', '0300-1234567'), true);
  assert.equal(verifyCallerPhone('+923001234567', '923001234567'), true);
  assert.equal(verifyCallerPhone('+923001234567', '+92 0300 1234567'), true);
  assert.equal(verifyCallerPhone('+923001234567', '۰۳۰۰۱۲۳۴۵۶۷'), true);
  assert.equal(verifyCallerPhone('+923001234567', '+923009999999'), false);
  assert.equal(verifyCallerPhone('+923001234567', ''), false);
  assert.equal(verifyCallerPhone(null, '+923001234567'), false);
});

test('resolveDateInput and resolveTimeInput accurately resolve relative dates in clinic timezone and 12h/24h times', () => {
  // 2026-11-30T20:00:00Z is 2026-12-01 01:00 in Asia/Karachi (Tuesday)
  const now = new Date('2026-11-30T20:00:00.000Z');
  assert.equal(resolveDateInput('today', 'Asia/Karachi', now), '2026-12-01');
  assert.equal(resolveDateInput('tomorrow', 'Asia/Karachi', now), '2026-12-02');
  assert.equal(resolveDateInput('kal', 'Asia/Karachi', now), '2026-12-02');
  assert.equal(resolveDateInput('day after tomorrow', 'Asia/Karachi', now), '2026-12-03');
  assert.equal(resolveDateInput('Friday', 'Asia/Karachi', now), '2026-12-04');
  assert.equal(resolveDateInput('2027-05-10', 'Asia/Karachi', now), '2027-05-10');

  assert.equal(resolveTimeInput('4 PM'), '16:00');
  assert.equal(resolveTimeInput('4:30 pm'), '16:30');
  assert.equal(resolveTimeInput('16:00'), '16:00');
  assert.equal(resolveTimeInput('9:00 AM'), '09:00');
});

test('doctorOffersService prevents assigning an unqualified doctor from another department', () => {
  assert.equal(doctorOffersService(DOCTORS[0], 'Dental Consultation', SERVICES).ok, true);
  assert.equal(doctorOffersService(DOCTORS[1], 'Dental Consultation', SERVICES).ok, false);
  assert.equal(doctorOffersService(DOCTORS[1], 'Hair PRP Treatment', SERVICES).ok, true);
  assert.equal(doctorOffersService(DOCTORS[0], 'Hair PRP Treatment', SERVICES).ok, false);
});

test('matchClinicService strictly rejects services not offered by the clinic', () => {
  const valid = matchClinicService('Hair PRP', SERVICES, DOCTORS);
  assert.equal(valid.ok, true);
  assert.equal(valid.label, 'Hair PRP Treatment');

  const invalid = matchClinicService('Cardiac Surgery', SERVICES, DOCTORS);
  assert.equal(invalid.ok, false);
  assert.match(invalid.message, /do not offer Cardiac Surgery/i);
});

test('findAvailableSlotsForDate returns real open slots, respects off days, and excludes current booking when rescheduling', () => {
  // Future Wednesday in 2027 (never in the past, not Sunday)
  const futureWed = '2027-06-09';
  const existing = [
    { id: 'appt-1', scheduled_at: null, requested_time: `${futureWed} 11:00` },
    { id: 'appt-2', scheduled_at: null, requested_time: `${futureWed} 11:30` },
  ];

  const slotsNormal = findAvailableSlotsForDate({
    date: futureWed,
    timezone: 'Asia/Karachi',
    clinicHours: '10:00 to 19:00',
    offDays: 'Sunday',
    doctorAvailability: '11:00 to 13:00',
    slotMinutes: 30,
    existingRows: existing,
  });
  assert.equal(slotsNormal.ok, true);
  assert.deepEqual([...slotsNormal.slots], ['12:00', '12:30']);

  // Excluding appt-1 frees 11:00 for rescheduling the same appointment
  const slotsReschedule = findAvailableSlotsForDate({
    date: futureWed,
    timezone: 'Asia/Karachi',
    clinicHours: '10:00 to 19:00',
    offDays: 'Sunday',
    doctorAvailability: '11:00 to 13:00',
    slotMinutes: 30,
    existingRows: existing,
    excludeAppointmentId: 'appt-1',
  });
  assert.equal(slotsReschedule.ok, true);
  assert.deepEqual([...slotsReschedule.slots], ['11:00', '12:00', '12:30']);

  // Sunday off day is rejected
  const futureSun = '2027-06-13';
  const sunResult = findAvailableSlotsForDate({
    date: futureSun,
    timezone: 'Asia/Karachi',
    clinicHours: '10:00 to 19:00',
    offDays: 'Sunday',
    slotMinutes: 30,
    existingRows: [],
  });
  assert.equal(sunResult.ok, false);

  // validateSlotRequest also enforces clinic offDays
  const slotSun = validateSlotRequest({
    date: futureSun,
    time: '12:00',
    timezone: 'Asia/Karachi',
    clinicHours: '10:00 to 19:00',
    offDays: 'Sunday',
    slotMinutes: 30,
  });
  assert.equal(slotSun.ok, false);
});
