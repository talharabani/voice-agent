const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { load } = require('./helpers/load-ts.cjs');

const compiled = ts.transpileModule(fs.readFileSync('src/lib/whatsapp.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const whatsappMessageModule = load('src/lib/whatsapp-message.ts');

function setup(overrides = {}, options = {}) {
  const row = {
    id: 'appt-1',
    reference_code: 'APT-2026-00125',
    user_id: 'owner-1',
    status: 'confirmed',
    whatsapp_status: 'not_sent',
    whatsapp_consent: true,
    customer_phone: '+923001234567',
    customer_name: 'Ayesha',
    scheduled_at: '2026-11-20T05:00:00.000Z',
    service: 'Consultation',
    whatsapp_retry_count: 0,
    ...overrides,
  };
  const clinic = {
    clinic_name: 'Test clinic',
    address: '10 Test Street',
    phone: '+923001111111',
    opening_hours: 'Mon–Sat 9–6',
    timezone: 'Asia/Karachi',
    auto_send_whatsapp: false,
    ...(options.clinic || {}),
  };
  const requests = [];
  class Query {
    constructor(table) { this.table = table; this.filters = []; this.values = null; }
    select() { return this; }
    eq(key, value) { this.filters.push(item => item[key] === value); return this; }
    in(key, values) { this.filters.push(item => values.includes(item[key])); return this; }
    update(values) { this.values = values; return this; }
    run() {
      const item = this.table === 'clinic_profiles' ? { ...clinic, user_id: 'owner-1' } : row;
      if (options.noClinic && this.table === 'clinic_profiles') return { data: null, error: null };
      if (!this.filters.every(filter => filter(item))) return { data: null, error: null };
      if (this.values) Object.assign(item, this.values);
      return { data: { ...item }, error: null };
    }
    single() { return Promise.resolve(this.run()); }
    maybeSingle() { return Promise.resolve(this.run()); }
    then(resolve, reject) { return Promise.resolve(this.run()).then(resolve, reject); }
  }
  const env = {
    META_ACCESS_TOKEN: 'test-token',
    META_PHONE_NUMBER_ID: '12345',
    WHATSAPP_APPOINTMENT_TEMPLATE: 'appointment_confirmation',
    META_GRAPH_API_VERSION: 'v99.0',
    META_APP_SECRET: 'test-secret',
    META_VERIFY_TOKEN: 'test-verify',
    ...options.env,
  };
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    require: name => {
      if (name === 'server-only') return {};
      if (name === '@/lib/whatsapp-message') return whatsappMessageModule;
      if (name === '@/lib/supabase/admin') return { supabaseAdmin: { from: table => new Query(table) } };
      throw new Error(`Unexpected dependency ${name}`);
    },
    process: { env },
    Intl,
    Date,
    AbortSignal,
    Error,
    fetch: async (url, init) => {
      requests.push({ url, body: JSON.parse(init.body) });
      if (options.timeout) throw new Error('timeout');
      return {
        ok: !options.rejected,
        status: options.rejected ? 400 : 200,
        json: async () =>
          options.rejected
            ? { error: { code: 132000, message: 'Template parameter mismatch' } }
            : { messages: [{ id: 'wamid.test' }] },
      };
    },
  });
  return { api: exports, row, requests };
}

test('confirmed booking sends clinic details and timezone in approved template', async () => {
  const { api, row, requests } = setup();
  await api.sendAppointmentConfirmation('appt-1', 'owner-1');
  assert.equal(row.whatsapp_status, 'accepted');
  assert.equal(row.whatsapp_message_id, 'wamid.test');
  assert.equal(requests.length, 1);
  const payload = requests[0].body;
  assert.equal(payload.to, '923001234567');
  assert.equal(payload.type, 'template');
  const values = payload.template.components[0].parameters.map(p => p.text);
  assert.equal(values.length, 7);
  assert.equal(values[1], 'Test clinic');
  assert.match(values[2], /APT-2026-00125/);
  assert.match(values[3], /10:00.*Asia\/Karachi/);
  assert.equal(values[4], '10 Test Street');
});

test('without template env var, sends formatted dynamic confirmation text with reference code', async () => {
  const { api, row, requests } = setup(
    { doctor_name: 'Dr. Ahmed', service: 'Dental Consultation', patient_concern: 'Private pain detail' },
    { env: { WHATSAPP_APPOINTMENT_TEMPLATE: '' } }
  );
  await api.sendAppointmentConfirmation('appt-1', 'owner-1');
  assert.equal(row.whatsapp_status, 'accepted');
  assert.equal(requests.length, 1);
  const payload = requests[0].body;
  assert.equal(payload.type, 'text');
  assert.match(payload.text.body, /Hello Ayesha,/);
  assert.match(payload.text.body, /Appointment Reference: APT-2026-00125/);
  assert.match(payload.text.body, /Clinic: Test clinic/);
  assert.match(payload.text.body, /Service: Dental Consultation/);
  assert.match(payload.text.body, /Doctor: Dr\. Ahmed/);
  assert.match(payload.text.body, /10:00 AM \(Asia\/Karachi\)/);
  assert.doesNotMatch(payload.text.body, /Private pain detail/);
});

test('a booking request does not send an unconfirmed slot', async () => {
  const { api, requests } = setup({ status: 'requested' });
  await api.sendAppointmentConfirmation('appt-1', 'owner-1');
  assert.equal(requests.length, 0);
});

test('explicit consent, valid international phone and exact slot are required', async () => {
  for (const changes of [{ whatsapp_consent: false }, { customer_phone: '03001234567' }, { scheduled_at: null }]) {
    const { api, row, requests } = setup(changes);
    await api.sendAppointmentConfirmation('appt-1', 'owner-1');
    assert.equal(requests.length, 0);
    assert.equal(row.whatsapp_status, 'setup_required');
    assert.ok(row.whatsapp_error);
  }
});

test('missing Meta credentials or clinic profile reports setup_required without simulating send', async () => {
  for (const options of [
    { env: { META_ACCESS_TOKEN: '' } },
    { env: { META_PHONE_NUMBER_ID: '' } },
    { noClinic: true },
  ]) {
    const { api, row, requests } = setup({}, options);
    await api.sendAppointmentConfirmation('appt-1', 'owner-1');
    assert.equal(requests.length, 0);
    assert.equal(row.whatsapp_status, 'setup_required');
  }
});

test('post-call dispatch sends automatically when clinic auto_send_whatsapp policy is enabled', async () => {
  const { api, row, requests } = setup(
    { whatsapp_consent: false, whatsapp_status: 'queued' },
    { clinic: { auto_send_whatsapp: true }, env: { WHATSAPP_APPOINTMENT_TEMPLATE: '' } }
  );
  const res = await api.sendAppointmentConfirmation('appt-1', 'owner-1', { postCall: true });
  assert.equal(res.sent, true);
  assert.equal(row.whatsapp_status, 'accepted');
  assert.equal(requests.length, 1);
});

test('post-call dispatch skips silently when caller did not request WhatsApp and clinic auto-send is off', async () => {
  const { api, row, requests } = setup({ whatsapp_consent: false, whatsapp_status: 'not_requested' });
  const res = await api.sendAppointmentConfirmation('appt-1', 'owner-1', { postCall: true });
  assert.equal(res.skipped, true);
  assert.equal(row.whatsapp_status, 'not_requested');
  assert.equal(requests.length, 0);
});

test('another account cannot send the appointment confirmation', async () => {
  const { api, requests } = setup();
  await assert.rejects(api.sendAppointmentConfirmation('appt-1', 'other-owner'));
  assert.equal(requests.length, 0);
});

test('concurrent confirmation requests claim only one send', async () => {
  const { api, requests } = setup();
  await Promise.all([
    api.sendAppointmentConfirmation('appt-1', 'owner-1'),
    api.sendAppointmentConfirmation('appt-1', 'owner-1'),
  ]);
  assert.equal(requests.length, 1);
});

test('provider rejection is failed with Meta error detail, and manual retry increments retry count', async () => {
  const { api, row } = setup({}, { rejected: true });
  await api.sendAppointmentConfirmation('appt-1', 'owner-1', { allowRetry: true });
  assert.equal(row.whatsapp_status, 'failed');
  assert.match(row.whatsapp_error, /132000/);
  assert.equal(row.whatsapp_retry_count, 1);
});

test('confirmation includes the assigned doctor and omits private patient concerns', async () => {
  const { api, requests } = setup({ doctor_name: 'Dr. Ayesha', patient_concern: 'Private patient concern' });
  await api.sendAppointmentConfirmation('appt-1', 'owner-1');
  assert.match(requests[0].body.template.components[0].parameters[2].text, /Dr\. Ayesha/);
  assert.doesNotMatch(JSON.stringify(requests[0].body), /Private patient concern/);
});

test('unknown send outcome is not automatically retried', async () => {
  const { api, row, requests } = setup({}, { timeout: true });
  await api.sendAppointmentConfirmation('appt-1', 'owner-1');
  await api.sendAppointmentConfirmation('appt-1', 'owner-1');
  assert.equal(row.whatsapp_status, 'unknown');
  assert.equal(requests.length, 1);
});

test('accepted or delivered messages are never sent again', async () => {
  for (const status of ['sending', 'accepted', 'sent', 'delivered', 'read']) {
    const { api, requests } = setup({ whatsapp_status: status });
    await api.sendAppointmentConfirmation('appt-1', 'owner-1');
    assert.equal(requests.length, 0);
  }
});
