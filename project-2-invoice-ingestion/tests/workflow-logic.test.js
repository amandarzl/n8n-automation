// Offline tests for the Code nodes inside the workflow JSON. Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const load = (p) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', p), 'utf8'));
const pipeline = load('workflows/invoice-ingestion.json');
const handler = load('workflows/error-handler.json');
const fixture = (name) => load(`samples/expected/${name}.json`);
const jsOf = (workflow, name) => workflow.nodes.find((n) => n.name === name).parameters.jsCode;

function runNode(js, items, others = {}, staticData = {}) {
  const $input = { all: () => items, first: () => items[0] };
  const $ = (name) => {
    const list = others[name];
    return { isExecuted: Boolean(list), itemMatching: (i) => list[i] };
  };
  return new Function('$input', '$', '$getWorkflowStaticData', js)($input, $, () => staticData);
}

const validate = (output, mimeType = 'application/pdf') => runNode(
  jsOf(pipeline, 'Validate Invoice'),
  [{ json: output === null ? {} : { output } }],
  { 'Normalize File': [{ json: { source: 'drive', filename: 'x.pdf', mimeType } }] },
)[0].json;

test('valid sample passes', () => {
  const r = validate(fixture('invoice-valid'));
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.is_valid, true);
});

test('math error sample reports the bad line and the bad total', () => {
  const r = validate(fixture('invoice-math-error'));
  assert.strictEqual(r.is_valid, false);
  assert.ok(r.errors.some((e) => e.startsWith('Line 2')), r.errors.join('; '));
  assert.ok(r.errors.some((e) => e.startsWith('subtotal + tax')), r.errors.join('; '));
});

test('low confidence sample is rejected', () => {
  const r = validate(fixture('invoice-low-confidence'));
  assert.strictEqual(r.is_valid, false);
  assert.ok(r.errors.some((e) => e.startsWith('confidence 0.55')), r.errors.join('; '));
});

test('tolerance: 0.01 is accepted, 0.02 is not', () => {
  const base = fixture('invoice-valid');
  assert.strictEqual(validate({ ...base, total: 571.21 }).is_valid, true);
  assert.strictEqual(validate({ ...base, total: 571.22 }).is_valid, false);
});

test('confidence of exactly 0.8 is accepted', () => {
  assert.strictEqual(validate({ ...fixture('invoice-valid'), confidence: 0.8 }).is_valid, true);
});

test('line amounts must add up to the subtotal', () => {
  const r = validate({ ...fixture('invoice-valid'), subtotal: 500, total: 561.2 });
  assert.ok(r.errors.some((e) => e.startsWith('Line amounts sum to 510.00')), r.errors.join('; '));
});

test('missing fields and impossible dates are reported', () => {
  const r = validate({ ...fixture('invoice-valid'), vendor_name: null, tax: null, invoice_date: '2026-02-30', due_date: '18/12/2026' });
  for (const part of ['vendor_name', 'field: tax', 'invoice_date is not', 'due_date is not']) {
    assert.ok(r.errors.some((e) => e.includes(part)), `${part}: ${r.errors.join('; ')}`);
  }
});

test('unsupported file type becomes an exception', () => {
  const r = validate(null, 'application/zip');
  assert.strictEqual(r.is_valid, false);
  assert.strictEqual(r.errors.length, 1);
  assert.strictEqual(r.raw_extraction, null);
});

test('Normalize File: one item per Gmail attachment', () => {
  const out = runNode(jsOf(pipeline, 'Normalize File'), [{
    json: { id: 'msg1' },
    binary: {
      attachment_0: { fileName: 'a.pdf', mimeType: 'application/octet-stream', data: '' },
      attachment_1: { fileName: 'b.png', mimeType: 'image/png', data: '' },
    },
  }]);
  assert.deepStrictEqual(out.map((o) => [o.json.source, o.json.mimeType, o.json.source_ref]), [
    ['gmail', 'application/pdf', 'gmail:msg1:attachment_0'],
    ['gmail', 'image/png', 'gmail:msg1:attachment_1'],
  ]);
  assert.ok(out.every((o) => o.binary.data));
});

test('Normalize File: Drive file keeps its file ID', () => {
  const [o] = runNode(jsOf(pipeline, 'Normalize File'),
    [{ json: { id: 'f1' }, binary: { data: { fileName: 'c.pdf', mimeType: 'application/pdf' } } }],
    { 'Download Drive File': [] });
  assert.strictEqual(o.json.source, 'drive');
  assert.strictEqual(o.json.drive_file_id, 'f1');
});

const fail = (store, id, retryOf, name = 'Invoice Ingestion Pipeline') => runNode(
  jsOf(handler, 'Plan Retry'),
  [{ json: { workflow: { name }, execution: { id, retryOf, error: { message: 'boom' } } } }],
  {}, store,
)[0].json;

test('Plan Retry: delays double, then it gives up', () => {
  const store = {};
  const delays = [fail(store, '1').delay_seconds];
  for (const id of ['2', '3', '4']) delays.push(fail(store, id, String(id - 1)).delay_seconds);
  assert.deepStrictEqual(delays, [60, 120, 240, 480]);
  const last = fail(store, '5', '4');
  assert.strictEqual(last.should_retry, false);
  assert.strictEqual(last.retries_used, 4);
});

test('Plan Retry: unknown history or other workflows are never retried', () => {
  assert.strictEqual(fail({}, '9', '8').should_retry, false);
  assert.strictEqual(fail({}, '9', '8').retries_used, 'unknown');
  assert.strictEqual(fail({}, '1', undefined, 'AI Lead Qualification').should_retry, false);
});
