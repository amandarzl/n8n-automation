// Offline tests of the Code nodes, run against the exported JSON: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const load = (file) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'workflows', 'support-agent', file), 'utf8'));

// Runs a Code node with stubbed n8n globals.
function run(file, nodeName, items, upstream = {}) {
  const code = load(file).nodes.find((n) => n.name === nodeName).parameters.jsCode;
  const $input = { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })) };
  const $ = (name) => ({ first: () => ({ json: upstream[name] }) });
  return new Function('$input', '$', code)($input, $)[0].json;
}

// A weekday at least a week ahead, so "future" checks stay true whenever the tests run.
function futureDate(weekday) {
  const d = new Date(Date.now() + 7 * 86400000);
  while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const MONDAY = futureDate(1);
const SUNDAY = futureDate(0);
const event = (from, to, extra = {}) => ({ id: from, start: { dateTime: `${MONDAY}T${from}:00+08:00` }, end: { dateTime: `${MONDAY}T${to}:00+08:00` }, ...extra });

const availability = (input) => run('tool-check-availability.json', 'Validate Request', [input]);
const slots = (events, duration = 30) => run('tool-check-availability.json', 'Compute Free Slots', events, { 'Validate Request': { date: MONDAY, duration_minutes: duration } });

test('availability request is validated', () => {
  assert.equal(availability({ date: MONDAY }).duration_minutes, 30);
  assert.equal(availability({ date: SUNDAY }).error, 'closed');
  assert.equal(availability({ date: '2020-01-06' }).error, 'date_in_past');
  assert.equal(availability({ date: 'tomorrow' }).error, 'invalid_date');
  assert.equal(availability({ date: '2099-02-30' }).error, 'invalid_date');
  assert.equal(availability({ date: MONDAY, duration_minutes: 5 }).error, 'invalid_duration');
});

test('empty calendar gives 16 half-hour slots from 9:00 to 17:00', () => {
  const result = slots([{}]);
  assert.equal(result.slot_count, 16);
  assert.equal(result.slots[0].start, `${MONDAY}T09:00:00+08:00`);
  assert.equal(result.slots.at(-1).end, `${MONDAY}T17:00:00+08:00`);
  assert.equal(result.slots.at(-1).label, '4:30 PM - 5:00 PM');
});

test('busy, all-day, free and cancelled events are handled', () => {
  const busy = slots([event('10:00', '11:00')]);
  assert.equal(busy.slot_count, 14);
  assert.ok(!busy.slots.some((s) => s.start.includes('T10:')));
  assert.equal(slots([{ start: { date: MONDAY }, end: { date: '2099-01-01' } }]).slot_count, 0);
  assert.equal(slots([event('10:00', '11:00', { transparency: 'transparent' })]).slot_count, 16);
  assert.equal(slots([event('10:00', '11:00', { status: 'cancelled' })]).slot_count, 16);
  assert.equal(slots([{}], 60).slots.at(-1).start, `${MONDAY}T16:00:00+08:00`);
});

const request = { name: 'Ana Cruz', email: 'Ana@Example.com', phone: '+63 917 000 0000', start_time: `${MONDAY}T10:00:00+08:00`, reason: 'Cleaning', customer_message: 'yes' };
const validate = (change = {}) => run('tool-book-appointment.json', 'Validate Booking', [{ ...request, ...change }]);

test('valid booking is normalised to clinic time', () => {
  const result = validate();
  assert.equal(result.valid, true);
  assert.equal(result.email, 'ana@example.com');
  assert.equal(result.end, `${MONDAY}T10:30:00+08:00`);
  assert.equal(validate({ start_time: `${MONDAY}T02:00:00Z` }).start, `${MONDAY}T10:00:00+08:00`);
  assert.equal(validate({ start_time: `${MONDAY} 10:00` }).start, `${MONDAY}T10:00:00+08:00`);
});

test('invalid bookings return structured errors', () => {
  const cases = [
    [{ name: ' ' }, 'missing_name'],
    [{ email: 'ana@' }, 'invalid_email'],
    [{ phone: '123' }, 'invalid_phone'],
    [{ reason: '' }, 'missing_reason'],
    [{ start_time: 'next Monday' }, 'invalid_start_time'],
    [{ start_time: '2020-01-06T10:00:00+08:00' }, 'time_in_past'],
    [{ start_time: `${SUNDAY}T10:00:00+08:00` }, 'closed'],
    [{ start_time: `${MONDAY}T08:30:00+08:00` }, 'outside_business_hours'],
    [{ start_time: `${MONDAY}T17:00:00+08:00` }, 'outside_business_hours'],
    [{ start_time: `${MONDAY}T10:15:00+08:00` }, 'invalid_slot'],
  ];
  for (const [change, error] of cases) {
    const result = validate(change);
    assert.equal(result.ok, false, error);
    assert.equal(result.error, error);
  }
});

test('booking needs an explicit yes as the latest customer message', () => {
  for (const yes of ['yes', 'Yes, please.', 'ok book it', 'confirmed', 'go ahead', 'opo']) assert.equal(validate({ customer_message: yes }).valid, true, yes);
  const others = ['', 'Book 10:00 AM please. Name: Ana Cruz', 'yes but make it 11', 'no', 'not yet', 'ok what about 2pm?', undefined];
  for (const message of others) assert.equal(validate({ customer_message: message }).error, 'confirmation_required', String(message));
});

test('slot re-check: free, taken, and already booked by the same patient', () => {
  const upstream = { 'Validate Booking': validate() };
  const check = (events) => run('tool-book-appointment.json', 'Check Slot', events, upstream);
  assert.equal(check([{}]).create, true);
  assert.equal(check([event('10:00', '10:30')]).error, 'slot_taken');
  const own = check([event('10:00', '10:30', { description: 'Reason: Cleaning\nEmail: ana@example.com' })]);
  assert.equal(own.create, false);
  assert.equal(own.status, 'already_booked');
});

test('escalation waits for a contact answer unless it is an emergency', () => {
  const prepare = (customer_message, urgency = 'medium') => run('tool-escalate-to-human.json', 'Prepare Ticket', [{ summary: 'x', urgency, customer_message }]);
  for (const message of ['yes', 'yes, use the email', 'Use those', 'the phone number please', 'Dana Lim, dana@example.com', '0917 000 0000', 'I prefer not to say']) assert.equal(prepare(message).ready, true, message);
  for (const message of ['I was charged twice for my last cleaning.', 'Your phone line never answers', 'My visit on 2026-12-01 went badly', 'no', '', undefined]) assert.equal(prepare(message).error, 'contact_confirmation_required', String(message));
  assert.equal(prepare('My face is swollen', 'emergency').ready, true);
});

test('ticket has safe defaults and escaped Slack text', () => {
  const ticket = run('tool-escalate-to-human.json', 'Prepare Ticket', [{ summary: '<!channel> help & now', urgency: 'PANIC', customer_message: 'yes' }]);
  assert.match(ticket.ticket_id, /^BS-\d{8}-[A-Z0-9]{4}$/);
  assert.equal(ticket.urgency, 'medium');
  assert.equal(ticket.customer_contact, 'not provided');
  assert.equal(ticket.category, 'other');
  const matched = run('tool-escalate-to-human.json', 'Match Ticket', [{}], { 'Prepare Ticket': ticket });
  assert.equal(matched.slack_summary, '&lt;!channel&gt; help &amp; now');
});

const prepared = (change = {}) => run('tool-escalate-to-human.json', 'Prepare Ticket', [{ summary: 'Charged twice again', customer_contact: 'ben@example.com', urgency: 'medium', category: 'billing', customer_message: 'yes', ...change }]);
const row = (change = {}) => ({ id: 'rec1', 'Ticket ID': 'BS-20260101-AAAA', Summary: 'Charged twice', 'Customer Contact': 'ben@example.com', Urgency: 'high', ...change });
const match = (ticket, rows) => run('tool-escalate-to-human.json', 'Match Ticket', rows, { 'Prepare Ticket': ticket });

test('only billing, staff and appointment tickets with a contact are searched', () => {
  assert.equal(prepared().search_formula, "AND({Status}='Open', {Category}='billing')");
  for (const change of [{ category: 'other' }, { category: "x') OR TRUE()" }, { urgency: 'emergency' }, { customer_contact: 'not provided' }]) assert.equal(prepared(change).search_formula, 'FALSE()', JSON.stringify(change));
});

test('a repeat complaint is added to the open ticket of the same contact', () => {
  const result = match(prepared(), [row()]);
  assert.equal(result.existing, true);
  assert.equal(result.ticket_id, 'BS-20260101-AAAA');
  assert.equal(result.record_id, 'rec1');
  assert.equal(result.urgency, 'high');
  assert.match(result.ticket_summary, /^Charged twice | Follow-up .*Charged twice again$/);
  assert.equal(match(prepared({ customer_contact: 'Ben, BEN@example.com' }), [row()]).existing, true);
  assert.equal(match(prepared({ customer_contact: '+63 917 000 0000' }), [row({ 'Customer Contact': '0917-000-0000' })]).existing, true);
});

test('another contact, no result or a failed search creates a new ticket', () => {
  for (const rows of [[row({ 'Customer Contact': 'reuben@example.com' })], [{}], [{ error: 'Unknown field' }]]) {
    const result = match(prepared(), rows);
    assert.equal(result.existing, false);
    assert.match(result.ticket_id, /^BS-/);
    assert.equal(result.ticket_summary, 'Charged twice again');
  }
});

test('exports hold no credentials or real IDs and set the error workflow', () => {
  for (const file of fs.readdirSync(path.join(__dirname, '..', 'workflows', 'support-agent'))) {
    const wf = load(file);
    assert.ok(!wf.id, file);
    assert.ok(wf.nodes.every((n) => !n.credentials), file);
    assert.equal(wf.settings.errorWorkflow, '{{ERROR_HANDLER_WORKFLOW_ID}}', file);
  }
});
