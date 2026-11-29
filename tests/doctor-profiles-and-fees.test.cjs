const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load-ts.cjs');

const fees = load('src/lib/voice/doctor-fees.ts');
const refApi = load('src/lib/voice/appointment-ref.ts', { crypto: require('node:crypto') });
const slots = load('src/lib/voice/slot-utils.ts');

const drAhmed = {
  id: 'doc-ahmed',
  name: 'Dr. Ahmed',
  title: 'Consultant Dermatologist',
  specialty: 'Dermatology',
  additional_specialties: ['Aesthetic Medicine'],
  qualifications: 'MBBS, FCPS',
  certifications: 'Board Certified',
  experience_years: 10,
  description: 'Skin, acne, and hair PRP treatments.',
  photo_url: null,
  availability: 'Mon-Fri: 16:00-20:00',
  working_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
  start_time: '16:00',
  end_time: '20:00',
  break_times: '18:00-18:30',
  supports_in_person: true,
  supports_online: true,
  fee_currency: 'PKR',
  initial_consultation_fee: 2500,
  followup_fee: 1500,
  online_consultation_fee: 2000,
  services_offered: [
    { id: 'svc-prp', name: 'PRP Consultation', fee: 3000, followup_fee: 2000, duration_minutes: 45, mode: 'in_person' },
  ],
  consultation_fee: 'PKR 2,500',
  slot_duration_minutes: 30,
  max_appointments_per_slot: 2,
  followup_rules: 'Follow-up applies within 14 days.',
  cancellation_policy: '4 hours notice',
  booking_restrictions: '',
  languages: ['Urdu', 'English'],
  concern_keywords: ['skin', 'acne', 'prp'],
};

const drNoFee = {
  ...drAhmed,
  id: 'doc-nofee',
  name: 'Dr. Sara',
  fee_currency: 'PKR',
  initial_consultation_fee: null,
  followup_fee: null,
  online_consultation_fee: null,
  services_offered: [],
  consultation_fee: '',
};

test('resolveDoctorFee returns exact clinic-configured initial, follow-up, online, and service-specific fees', () => {
  const initial = fees.resolveDoctorFee({ doctor: drAhmed, visitType: 'initial', consultationMode: 'in_person' });
  assert.equal(initial.configured, true);
  assert.equal(initial.formatted, 'PKR 2,500');
  assert.match(initial.message, /PKR 2,500/);

  const followup = fees.resolveDoctorFee({ doctor: drAhmed, visitType: 'followup', consultationMode: 'in_person' });
  assert.equal(followup.configured, true);
  assert.equal(followup.formatted, 'PKR 1,500');

  const online = fees.resolveDoctorFee({ doctor: drAhmed, visitType: 'initial', consultationMode: 'online' });
  assert.equal(online.configured, true);
  assert.equal(online.formatted, 'PKR 2,000');

  const prp = fees.resolveDoctorFee({ doctor: drAhmed, serviceName: 'PRP Consultation', visitType: 'initial' });
  assert.equal(prp.configured, true);
  assert.equal(prp.formatted, 'PKR 3,000');

  const prpFu = fees.resolveDoctorFee({ doctor: drAhmed, serviceName: 'PRP Consultation', visitType: 'followup' });
  assert.equal(prpFu.configured, true);
  assert.equal(prpFu.formatted, 'PKR 2,000');
});

test('resolveDoctorFee never invents or hardcodes a fee when unconfigured', () => {
  const unconfigured = fees.resolveDoctorFee({ doctor: drNoFee });
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.formatted, null);
  assert.match(unconfigured.message, /not published|confirm/i);
});

test('resolveDoctorFee supports multi-clinic currencies independently', () => {
  const usDoctor = { ...drAhmed, fee_currency: 'USD', initial_consultation_fee: 120, followup_fee: 75 };
  const res = fees.resolveDoctorFee({ doctor: usDoctor });
  assert.equal(res.formatted, 'USD 120');
  assert.equal(fees.resolveDoctorFee({ doctor: usDoctor, visitType: 'followup' }).formatted, 'USD 75');
});

test('doctorOffersService matches doctor services_offered and additional_specialties', () => {
  assert.equal(refApi.doctorOffersService(drAhmed, 'PRP Consultation', []).ok, true);
  assert.equal(refApi.doctorOffersService(drAhmed, 'Aesthetic Medicine', []).ok, true);
  assert.equal(refApi.doctorOffersService(drAhmed, 'Neurosurgery', []).ok, false);
});

test('slot-utils enforces doctor working_days, start/end hours, break_times, and max_appointments_per_slot', () => {
  // 2099-11-28 is a Saturday (not in drAhmed.working_days Mon-Fri)
  const satCheck = slots.validateSlotRequest({
    date: '2099-11-28',
    time: '16:00',
    timezone: 'Asia/Karachi',
    workingDays: drAhmed.working_days,
    startTime: drAhmed.start_time,
    endTime: drAhmed.end_time,
    breakTimes: drAhmed.break_times,
    slotMinutes: 30,
  });
  assert.equal(satCheck.ok, false);

  // 2099-11-27 is a Friday; 18:00 falls inside break 18:00-18:30
  const breakCheck = slots.validateSlotRequest({
    date: '2099-11-27',
    time: '18:00',
    timezone: 'Asia/Karachi',
    workingDays: drAhmed.working_days,
    startTime: drAhmed.start_time,
    endTime: drAhmed.end_time,
    breakTimes: drAhmed.break_times,
    slotMinutes: 30,
  });
  assert.equal(breakCheck.ok, false);
  assert.match(breakCheck.message, /break/i);

  // Available slots on Friday exclude 18:00 break and respect maxPerSlot=2
  const fridayOneBooked = [
    { id: 'a1', scheduled_at: null, requested_time: '2099-11-27 16:00' },
  ];
  const openSlots = slots.findAvailableSlotsForDate({
    date: '2099-11-27',
    timezone: 'Asia/Karachi',
    workingDays: drAhmed.working_days,
    startTime: drAhmed.start_time,
    endTime: drAhmed.end_time,
    breakTimes: drAhmed.break_times,
    slotMinutes: 30,
    maxPerSlot: 2,
    existingRows: fridayOneBooked,
  });
  assert.equal(openSlots.ok, true);
  const slotArr = [...openSlots.slots];
  assert.equal(slotArr.includes('16:00'), true); // 1 of 2 booked -> still open!
  assert.equal(slotArr.includes('18:00'), false); // break excluded!
  assert.equal(slotArr.includes('18:30'), true);

  // When 2 of 2 are booked at 16:00, 16:00 becomes full
  const fridayTwoBooked = [
    { id: 'a1', scheduled_at: null, requested_time: '2099-11-27 16:00' },
    { id: 'a2', scheduled_at: null, requested_time: '2099-11-27 16:00' },
  ];
  const fullCheck = slots.findAvailableSlotsForDate({
    date: '2099-11-27',
    timezone: 'Asia/Karachi',
    workingDays: drAhmed.working_days,
    startTime: drAhmed.start_time,
    endTime: drAhmed.end_time,
    breakTimes: drAhmed.break_times,
    slotMinutes: 30,
    maxPerSlot: 2,
    existingRows: fridayTwoBooked,
  });
  assert.equal(fullCheck.ok, true);
  assert.equal([...fullCheck.slots].includes('16:00'), false);
});
