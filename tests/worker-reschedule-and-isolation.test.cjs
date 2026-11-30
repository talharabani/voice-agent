const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { load } = require('./helpers/load-ts.cjs');

const AGENT_A = '11111111-1111-4111-8111-111111111111';
const AGENT_B = '22222222-2222-4222-8222-222222222222';
const DOC_A1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const DOC_A2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';

function createHarness() {
  const agents = [
    { id: AGENT_A, user_id: 'clinic-a', timezone: 'Asia/Karachi', is_active: true },
    { id: AGENT_B, user_id: 'clinic-b', timezone: 'Asia/Karachi', is_active: true },
  ];
  const appointments = [];
  const conversations = [];
  const leads = [];

  const clinicDirectories = {
    'clinic-a': {
      clinic: {
        user_id: 'clinic-a',
        clinic_name: 'ABC Clinic',
        address: 'Lahore',
        phone: '+923001111111',
        opening_hours: 'Mon-Sat 10:00 to 19:00',
        off_days: 'Sunday',
        timezone: 'Asia/Karachi',
        default_slot_minutes: 30,
        auto_send_whatsapp: false,
      },
      doctors: [
        {
          id: DOC_A1,
          name: 'Dr. Ahmed',
          specialty: 'Dentist',
          qualifications: 'BDS',
          experience_years: 8,
          description: 'Dental checkup and whitening',
          photo_url: null,
          availability: 'Mon-Sat 10:00 to 19:00',
          working_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
          start_time: '10:00',
          end_time: '19:00',
          break_times: '',
          supports_in_person: true,
          supports_online: false,
          fee_currency: 'PKR',
          initial_consultation_fee: 2000,
          followup_fee: 1000,
          online_consultation_fee: null,
          services_offered: [],
          consultation_fee: 'PKR 2,000',
          slot_duration_minutes: 30,
          max_appointments_per_slot: 1,
          languages: ['Urdu', 'English'],
          concern_keywords: ['dental', 'teeth'],
        },
        {
          id: DOC_A2,
          name: 'Dr. Bilal',
          specialty: 'Dentist',
          qualifications: 'BDS, FCPS',
          experience_years: 10,
          description: 'Dental consultation and root canal',
          photo_url: null,
          availability: 'Mon-Sat 10:00 to 19:00',
          working_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
          start_time: '10:00',
          end_time: '19:00',
          break_times: '',
          supports_in_person: true,
          supports_online: false,
          fee_currency: 'PKR',
          initial_consultation_fee: 2500,
          followup_fee: 1200,
          online_consultation_fee: null,
          services_offered: [],
          consultation_fee: 'PKR 2,500',
          slot_duration_minutes: 30,
          max_appointments_per_slot: 1,
          languages: ['Urdu', 'English'],
          concern_keywords: ['dental', 'teeth'],
        },
      ],
      services: [
        { id: 'svc-1', name: 'Dental Consultation', category: 'Dental', description: 'Dental exam', fee: 'PKR 2,000', duration_minutes: 30, doctor_ids: [] },
      ],
      available: true,
    },
    'clinic-b': {
      clinic: {
        user_id: 'clinic-b',
        clinic_name: 'XYZ Clinic',
        address: 'Karachi',
        phone: '+923002222222',
        opening_hours: 'Mon-Sat 09:00 to 18:00',
        off_days: 'Sunday',
        timezone: 'Asia/Karachi',
        default_slot_minutes: 30,
        auto_send_whatsapp: false,
      },
      doctors: [],
      services: [],
      available: true,
    },
  };

  class Query {
    constructor(table) {
      this.table = table;
      this.filters = [];
      this.insertRow = null;
      this.updateValues = null;
    }
    select() { return this; }
    eq(k, v) { this.filters.push((r) => r[k] === v); return this; }
    neq(k, v) { this.filters.push((r) => r[k] !== v); return this; }
    in(k, vals) { this.filters.push((r) => vals.includes(r[k])); return this; }
    ilike(k, pattern) {
      const re = new RegExp('^' + String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$', 'i');
      this.filters.push((r) => r[k] != null && re.test(String(r[k])));
      return this;
    }
    or(expr) {
      const parts = expr.split(',');
      this.filters.push((r) =>
        parts.some((p) => {
          const [col, op, ...rest] = p.split('.');
          const val = rest.join('.');
          if (op === 'eq') return r[col] === val;
          if (op === 'ilike') return String(r[col] ?? '').toLowerCase() === val.toLowerCase();
          return false;
        })
      );
      return this;
    }
    limit() { return this; }
    order() { return this; }
    insert(row) { this.insertRow = row; return this; }
    update(vals) { this.updateValues = vals; return this; }
    _rows() {
      const source =
        this.table === 'agents'
          ? agents
          : this.table === 'conversations'
            ? conversations
            : this.table === 'leads'
              ? leads
              : appointments;
      return source.filter((r) => this.filters.every((f) => f(r)));
    }
    _exec(singleMode) {
      if (this.insertRow) {
        const target =
          this.table === 'conversations'
            ? conversations
            : this.table === 'leads'
              ? leads
              : appointments;
        const created = {
          id: crypto.randomUUID(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          modification_history: [],
          ...this.insertRow,
        };
        target.push(created);
        return { data: { ...created }, error: null };
      }
      const matched = this._rows();
      if (this.updateValues) {
        for (const r of matched) Object.assign(r, this.updateValues);
        return { data: singleMode ? (matched[0] ? { ...matched[0] } : null) : matched.map((r) => ({ ...r })), error: null };
      }
      if (singleMode) return { data: matched[0] ? { ...matched[0] } : null, error: null };
      return { data: matched.map((r) => ({ ...r })), error: null };
    }
    single() { return Promise.resolve(this._exec(true)); }
    maybeSingle() { return Promise.resolve(this._exec(true)); }
    then(resolve, reject) { return Promise.resolve(this._exec(false)).then(resolve, reject); }
  }

  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  const route = load(
    'src/app/api/worker/bookings/route.ts',
    {
      'next/server': { NextResponse: Response },
      crypto,
      '@/lib/worker-auth': { requireWorkerSecret() {} },
      '@/lib/api-helpers': {
        ApiError,
        apiErrorResponse(err) {
          return Response.json({ error: err.message }, { status: err.status || 500 });
        },
      },
      '@/lib/supabase/admin': { supabaseAdmin: { from: (table) => new Query(table) } },
      '@/lib/clinic-directory': { async loadClinicDirectory(userId) { return clinicDirectories[userId]; } },
      '@/lib/whatsapp': {
        async notifyClinicStaff() { return { whatsappSent: false, webhookSent: false }; },
        async sendAppointmentConfirmation() { return { sent: false, status: 'setup_required' }; },
        whatsappConfigured() { return false; },
      },
    }
  );

  async function callApi(payload) {
    const res = await route.POST(
      new Request('https://test.example/api/worker/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    );
    return { status: res.status, body: await res.json() };
  }

  return { callApi, appointments, conversations, leads };
}

test('call_ended persists LiveKit conversation transcript, links appointment, creates lead, and stays idempotent', async () => {
  const { callApi, appointments, conversations, leads } = createHarness();

  const booked = await callApi({
    action: 'book_appointment',
    agent_id: AGENT_A,
    name: 'Zainab',
    phone: '03001234567',
    doctor: 'Dr. Ahmed',
    date: '2027-06-09',
    time: '15:00',
    service: 'Dental Consultation',
  });
  assert.equal(booked.body.ok, true);

  const payload = {
    action: 'call_ended',
    agent_id: AGENT_A,
    room_name: 'clinic-room-xyz',
    duration_seconds: 64,
    transcript: [
      { role: 'assistant', content: 'Hi, how can I help?' },
      { role: 'user', content: 'Book Dr. Ahmed at 3 PM' },
    ],
    appointment_ids: [booked.body.appointment_id],
    reference_codes: [booked.body.reference_code],
  };

  const first = await callApi(payload);
  assert.equal(first.body.ok, true);
  assert.ok(first.body.conversation_id);
  assert.equal(conversations.length, 1);
  assert.equal(conversations[0].intent, 'appointment_booking');
  assert.equal(conversations[0].transcript.length, 2);
  assert.equal(appointments[0].conversation_id, first.body.conversation_id);
  assert.equal(leads.length, 1);

  // Duplicate call_ended for same room_name does NOT create duplicate conversation or lead
  const second = await callApi(payload);
  assert.equal(second.body.conversation_id, first.body.conversation_id);
  assert.equal(conversations.length, 1);
  assert.equal(leads.length, 1);
});

test('full booking -> verification (varied phone formats) -> cross-clinic block -> rescheduling & slot release', async () => {
  const { callApi, appointments } = createHarness();

  // 1. Book a new appointment (future Wednesday 2027-06-09 at 16:00)
  const booked = await callApi({
    action: 'book_appointment',
    agent_id: AGENT_A,
    name: 'Ali Raza',
    phone: '+923001234567',
    doctor: 'Dr. Ahmed',
    date: '2027-06-09',
    time: '4 PM',
    service: 'Dental Consultation',
  });
  assert.equal(booked.status, 200);
  assert.equal(booked.body.ok, true);
  const ref = booked.body.reference_code;
  assert.match(ref, /^\d{5}$/, 'Reference number must be exactly 5 digits with no prefixes');
  assert.equal(appointments.length, 1);

  // 2. Verify with different phone number formats (local 0300, 92300, trunk zero +92 0300, Urdu digits)
  for (const phoneVariant of ['03001234567', '923001234567', '+92 0300 1234567', '۰۳۰۰۱۲۳۴۵۶۷']) {
    const lookup = await callApi({
      action: 'lookup_appointment',
      agent_id: AGENT_A,
      reference_code: ref,
      phone: phoneVariant,
    });
    assert.equal(lookup.body.ok, true, `Failed for phone variant: ${phoneVariant}`);
    assert.equal(lookup.body.verified, true);
    assert.equal(lookup.body.appointment.reference_code, ref);
  }

  // 3. Wrong phone is rejected
  const wrongPhone = await callApi({
    action: 'lookup_appointment',
    agent_id: AGENT_A,
    reference_code: ref,
    phone: '+923009999999',
  });
  assert.equal(wrongPhone.body.ok, false);
  assert.equal(wrongPhone.body.verified, false);

  // 4. Cross-clinic isolation: Clinic B cannot access Clinic A's appointment even with exact code + phone
  const crossTenant = await callApi({
    action: 'lookup_appointment',
    agent_id: AGENT_B,
    reference_code: ref,
    phone: '+923001234567',
  });
  assert.equal(crossTenant.body.ok, false);
  assert.equal(crossTenant.body.verified, false);

  // 5. Reschedule to unavailable Sunday -> rejected WITHOUT modifying original booking
  const badDate = await callApi({
    action: 'modify_appointment',
    agent_id: AGENT_A,
    reference_code: ref,
    phone: '03001234567',
    new_date: '2027-06-13', // Sunday off day
    new_time: '15:00',
  });
  assert.equal(badDate.body.ok, false);
  assert.equal(appointments[0].requested_time, '2027-06-09 16:00');

  // 6. Reschedule to new date + time + different doctor (Dr. Bilal)
  const moved = await callApi({
    action: 'modify_appointment',
    agent_id: AGENT_A,
    reference_code: ref,
    phone: '03001234567',
    new_date: '2027-06-10',
    new_time: '2 PM',
    new_doctor: 'Dr. Bilal',
  });
  assert.equal(moved.body.ok, true);
  assert.equal(moved.body.reference_code, ref, 'Original 5-digit reference must be preserved');
  assert.equal(moved.body.status, 'rescheduled');
  assert.equal(moved.body.doctor, 'Dr. Bilal');
  assert.equal(moved.body.requested_time, '2027-06-10 14:00');
  assert.equal(appointments.length, 1, 'Must update existing appointment, never duplicate');

  // 7. Original slot (Dr. Ahmed, 2027-06-09 16:00) is now released and available for another booking!
  const recheckOldSlot = await callApi({
    action: 'check_availability',
    agent_id: AGENT_A,
    doctor: 'Dr. Ahmed',
    date: '2027-06-09',
    time: '16:00',
    service: 'Dental Consultation',
  });
  assert.equal(recheckOldSlot.body.ok, true);
  assert.equal(recheckOldSlot.body.available, true);
});

test('duplicate book_appointment is idempotent and check_availability returns real alternative_slots when slot is taken', async () => {
  const { callApi, appointments } = createHarness();

  // First booking succeeds
  const first = await callApi({
    action: 'book_appointment',
    agent_id: AGENT_A,
    name: 'Hina Tariq',
    phone: '03005554444',
    doctor: 'Dr. Ahmed',
    date: '2027-06-09',
    time: '4:00 p.m.',
    service: 'Dental Consultation',
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.ok, true);
  assert.equal(appointments.length, 1);

  // Exact duplicate retry by same caller returns idempotent confirmation instead of failing "slot already taken"
  const dup = await callApi({
    action: 'book_appointment',
    agent_id: AGENT_A,
    name: 'Hina Tariq',
    phone: '+923005554444',
    doctor: 'Dr. Ahmed',
    date: '2027-06-09',
    time: '16:00:00',
    service: 'Dental Consultation',
  });
  assert.equal(dup.status, 200);
  assert.equal(dup.body.ok, true);
  assert.equal(dup.body.idempotent, true);
  assert.equal(dup.body.reference_code, first.body.reference_code);
  assert.equal(appointments.length, 1);

  // Another caller checking the same booked slot gets available=false + real alternative_slots
  const takenCheck = await callApi({
    action: 'check_availability',
    agent_id: AGENT_A,
    doctor: 'Dr. Ahmed',
    date: '2027-06-09',
    time: '4 PM',
    service: 'Dental Consultation',
  });
  assert.equal(takenCheck.status, 200);
  assert.equal(takenCheck.body.ok, true);
  assert.equal(takenCheck.body.available, false);
  assert.ok(Array.isArray(takenCheck.body.alternative_slots));
  assert.ok(takenCheck.body.alternative_slots.length > 0);
  assert.ok(!takenCheck.body.alternative_slots.includes('16:00'));
});

test('matchClinicService matches skin consultation to a Dermatologist via clinical synonyms', () => {
  const { matchClinicService, resolveTimeInput } = load('src/lib/voice/slot-utils.ts');
  const directory = {
    clinic: { clinic_name: 'SKIN AESTHETIC' },
    doctors: [
      {
        id: 'doc-skin-1',
        name: 'Dr. Abdullah',
        specialty: 'Dermatologist',
        additional_specialties: [],
        services_offered: [],
        concern_keywords: [],
        description: '',
      },
    ],
    services: [
      { id: 'svc-acne', name: 'Acne Treatment', category: 'Dermatology', description: '', fee: 'PKR 3,000', duration_minutes: 30, doctor_ids: [] },
    ],
  };

  const matched = matchClinicService('skin consultation', directory.services, directory.doctors);
  assert.equal(matched.ok, true, 'Should match skin consultation to Dermatology clinic');

  const rejected = matchClinicService('cardiology surgery', directory.services, directory.doctors);
  assert.equal(rejected.ok, false, 'Should still reject unrelated services not offered by clinic');

  assert.equal(resolveTimeInput('16:00:00'), '16:00');
  assert.equal(resolveTimeInput('4:00 p.m.'), '16:00');
  assert.equal(resolveTimeInput('around 4 pm'), '16:00');
});
