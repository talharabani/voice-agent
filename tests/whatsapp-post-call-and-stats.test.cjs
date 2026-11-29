const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load-ts.cjs');

const statsApi = load('src/lib/appointment-stats.ts');
const messageApi = load('src/lib/whatsapp-message.ts');

test('computeAppointmentStats calculates timezone-aware Today count and lifecycle buckets', () => {
  // 2026-11-28T20:30:00Z is:
  // - 2026-11-29 01:30 in Asia/Karachi (UTC+5)
  // - 2026-11-28 15:30 in America/New_York (UTC-5)
  const now = new Date('2026-11-28T20:30:00.000Z');
  const rows = [
    { status: 'confirmed', scheduled_at: '2026-11-29T05:00:00.000Z', requested_time: '2026-11-29 10:00' }, // Nov 29 in Karachi, Nov 29 00:00 in NY
    { status: 'confirmed', scheduled_at: '2026-11-28T21:00:00.000Z', requested_time: '2026-11-29 02:00' }, // Nov 29 in Karachi, Nov 28 in NY
    { status: 'requested', scheduled_at: null, requested_time: '2026-11-29 14:00' }, // Pending today in Karachi
    { status: 'pending', scheduled_at: null, requested_time: '2026-12-01 11:00' },
    { status: 'rescheduled', scheduled_at: '2026-11-29T09:00:00.000Z', requested_time: '2026-11-29 14:00' }, // Nov 29 in Karachi
    { status: 'cancelled', scheduled_at: '2026-11-29T06:00:00.000Z', requested_time: '2026-11-29 11:00' }, // Cancelled today -> excluded from todayTotal
  ];

  const karachi = statsApi.computeAppointmentStats(rows, 'Asia/Karachi', now);
  assert.equal(karachi.todayDateKey, '2026-11-29');
  assert.equal(karachi.todayTotal, 4);
  assert.equal(karachi.confirmed, 2);
  assert.equal(karachi.pending, 2);
  assert.equal(karachi.rescheduled, 1);
  assert.equal(karachi.cancelled, 1);

  const ny = statsApi.computeAppointmentStats(rows, 'America/New_York', now);
  assert.equal(ny.todayDateKey, '2026-11-28');
  assert.equal(ny.todayTotal, 1);
});

test('deriveBookingSource distinguishes AI Voice Call vs Manual Dashboard bookings', () => {
  assert.equal(statsApi.deriveBookingSource({ booking_source: 'ai_voice_call', call_summary: '' }), 'ai_voice_call');
  assert.equal(statsApi.deriveBookingSource({ booking_source: 'manual_dashboard', call_summary: '' }), 'manual_dashboard');
  assert.equal(
    statsApi.deriveBookingSource({ booking_source: null, call_summary: 'Manually scheduled in dashboard\nService: Dental' }),
    'manual_dashboard'
  );
  assert.equal(
    statsApi.deriveBookingSource({ booking_source: null, call_summary: 'Booked via LiveKit voice worker' }),
    'ai_voice_call'
  );
});

test('buildWhatsAppConfirmationText renders dynamic clinic, reference ID, doctor, and timezone without hardcoded data', () => {
  const clinic = {
    clinic_name: 'ABC Clinic',
    address: '12 Main Blvd, Lahore',
    phone: '+923001112233',
    opening_hours: 'Mon-Sat 10 AM - 7 PM',
    timezone: 'Asia/Karachi',
  };
  const appointment = {
    customer_name: 'John',
    reference_code: 'APT-2026-00125',
    service: 'Dental Consultation',
    doctor_name: 'Dr. Ahmed',
    requested_doctor: 'Dr. Ahmed',
    scheduled_at: '2026-11-28T11:00:00.000Z', // 4:00 PM Asia/Karachi
    requested_time: '2026-11-28 16:00',
    status: 'confirmed',
  };

  const text = messageApi.buildWhatsAppConfirmationText(appointment, clinic);
  assert.match(text, /Hello John,/);
  assert.match(text, /Your appointment has been successfully confirmed\./);
  assert.match(text, /Appointment Reference: APT-2026-00125/);
  assert.match(text, /Clinic: ABC Clinic/);
  assert.match(text, /Service: Dental Consultation/);
  assert.match(text, /Doctor: Dr\. Ahmed/);
  assert.match(text, /Date: Saturday, November 28, 2026/);
  assert.match(text, /Time: 4:00 PM \(Asia\/Karachi\)/);
  assert.match(text, /reschedule or cancel/i);
});
