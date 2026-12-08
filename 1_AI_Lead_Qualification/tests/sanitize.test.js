// Offline tests for the "Sanitize & Extract Domain" Code node. Run: node --test tests/sanitize.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const workflow = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'project1_lead_qualification_workflow.json'), 'utf8'));
const js = workflow.nodes.find((n) => n.name === 'Sanitize & Extract Domain').parameters.jsCode;
const run = (json) => new Function('$input', js)({ all: () => [{ json }] })[0].json;

// Shape of a Tally "FORM_RESPONSE" webhook, wrapped in `body` as the n8n Webhook node does.
const tally = (fields) => ({
  headers: {},
  body: {
    eventId: 'evt_1',
    eventType: 'FORM_RESPONSE',
    createdAt: '2026-12-06T10:00:00.000Z',
    data: {
      responseId: 'r1',
      formId: 'f1',
      formName: 'Contact us',
      fields: fields.map(([label, value], i) => ({ key: 'question_' + i, label, type: 'INPUT_TEXT', value })),
    },
  },
});

test('Tally payload is mapped to the lead fields', () => {
  const lead = run(tally([
    ['Full name', ' Jordan Reyes '],
    ['Email', 'Jordan.Reyes@Example.com'],
    ['Company website', 'https://www.example.com/about'],
    ['Message', 'We want to automate lead follow-up.'],
  ]));
  assert.deepStrictEqual(lead, {
    full_name: 'Jordan Reyes',
    email: 'jordan.reyes@example.com',
    company_domain: 'example.com',
    message: 'We want to automate lead follow-up.',
  });
});

test('Tally: company website is optional, the domain comes from the email', () => {
  const lead = run(tally([['Full name', 'A B'], ['Email', 'a@acme.io'], ['Company website', null], ['Message', 'hi']]));
  assert.strictEqual(lead.company_domain, 'acme.io');
});

test('Tally: invalid or missing email still fails the run', () => {
  assert.throws(() => run(tally([['Full name', 'A'], ['Email', 'not-an-email'], ['Message', 'x']])), /Invalid or missing email/);
  assert.throws(() => run(tally([['Full name', 'A'], ['Message', 'x']])), /Invalid or missing email/);
});

test('the original JSON body format keeps working', () => {
  const lead = run({ body: { full_name: 'Sam Cruz', email: 'sam.cruz@example.com', company_domain: 'example.com', message: 'Hello' } });
  assert.strictEqual(lead.email, 'sam.cruz@example.com');
  assert.strictEqual(lead.full_name, 'Sam Cruz');
});

test('the original format with a bad email still fails', () => {
  assert.throws(() => run({ body: { email: 'not-an-email' } }), /Invalid or missing email/);
});
