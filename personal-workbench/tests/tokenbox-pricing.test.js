'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const modulePath = path.join(__dirname, '..', 'tokenbox-pricing.js');
const assetPath = (name) => path.join(__dirname, '..', 'assets', 'tokenbox', name);
const api = () => {
  assert.ok(fs.existsSync(modulePath), 'native TokenBox pricing module must exist');
  return require(modulePath);
};
const noAliases = { version: 1, exact: {}, prefix_families: [] };
const multiplierFields = [
  'input_multiplier', 'cache_read_multiplier', 'cache_write_multiplier', 'output_multiplier',
];
const longRule = () => ({
  threshold_tokens: 100,
  input_multiplier: '2',
  cache_read_multiplier: '3',
  cache_write_multiplier: '4',
  output_multiplier: '1.5',
});
const entry = (overrides = {}) => ({
  model: 'fixture',
  provider_family: 'fixture',
  currency: 'USD',
  per_million: {
    input: '2', cache_read: '0.5', cache_write: '3',
    cache_write_5m: '4', cache_write_1h: '6', output: '8',
  },
  source_url: 'https://example.invalid/pricing',
  source_note: 'Synthetic pricing fixture',
  ...overrides,
});
const catalog = (entries = [entry()]) => ({ version: 7, captured_at: '2026-09-17', entries });
const engineFor = (overrides = {}) => api().createPricingEngine(catalog([entry(overrides)]), noAliases);
const usage = (overrides = {}) => ({
  model_raw: 'fixture',
  input_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  cache_write_5m_tokens: 0,
  cache_write_1h_tokens: 0,
  output_tokens: 0,
  ...overrides,
});
const line = (token_type, tokens, unit_price_per_million, amount) => ({
  token_type, tokens, unit_price_per_million, amount,
});

test('exports only the fixed-point helpers and pricing factory', () => {
  assert.deepEqual(Object.keys(api()).sort(), ['SCALE', 'createPricingEngine', 'formatAmount', 'parseAmount']);
  assert.equal(api().SCALE, 10000000000n);
});

test('bundled pricing assets match the root Rust include snapshots byte-for-byte', () => {
  // SHA-256 of TokenBox root pricing/{catalog,aliases}.json, not src-tauri/pricing.
  const snapshots = {
    'pricing-catalog.json': 'cab6aa143cea540f037081cfe603613e938f172f95b5ada751b8cd354b57b003',
    'pricing-aliases.json': '508838fbb2363e725aff6c2e99f62f075538d421740a1b3a59802bee70fe8f41',
  };
  for (const [name, digest] of Object.entries(snapshots)) {
    assert.ok(fs.existsSync(assetPath(name)), `${name} must be bundled`);
    assert.equal(createHash('sha256').update(fs.readFileSync(assetPath(name))).digest('hex'), digest);
  }
});

test('parseAmount parses decimal strings exactly, including negative deltas', () => {
  const { parseAmount } = api();
  for (const [text, expected] of [
    ['0', 0n], ['-0.000', 0n], ['1', 10000000000n],
    ['0001.23000', 12300000000n], ['-0.0000000001', -1n],
    ['0.0000000001', 1n], ['0.000000000100', 1n],
    ['9007199254740993.1234567890', 90071992547409931234567890n],
    ['+2.5', 25000000000n],
  ]) {
    assert.equal(parseAmount(text), expected, text);
  }
});

test('parseAmount rejects invalid types and decimal syntax instead of fabricating zero', () => {
  const { parseAmount } = api();
  for (const value of [null, undefined, 0, 1n, {}, [], true]) {
    assert.throws(() => parseAmount(value), TypeError);
  }
  for (const value of ['', ' ', ' 1', '1 ', '1\n', '.', '-', '1.', '.5', '1e3', 'NaN', 'Infinity', '0x10', '1_000', '1,000', '--1', '1.2.3']) {
    assert.throws(() => parseAmount(value), /decimal/i, JSON.stringify(value));
  }
});

test('parseAmount rejects excess nonzero precision and values beyond the Rust decimal range', () => {
  const { parseAmount, SCALE } = api();
  const max = '79228162514264337593543950335';
  assert.equal(parseAmount(max), BigInt(max) * SCALE);
  assert.equal(parseAmount(`-${max}`), -BigInt(max) * SCALE);
  for (const value of ['0.00000000001', '-0.00000000001', '1.00000000001',
    '79228162514264337593543950336', '-79228162514264337593543950336',
    `${max}.0000000001`, '9'.repeat(1000)]) {
    assert.throws(() => parseAmount(value), RangeError, value);
  }
});

test('formatAmount normalizes signs and trailing zeros without scientific notation', () => {
  const { formatAmount, parseAmount } = api();
  for (const [value, expected] of [
    [0n, '0'], [1n, '0.0000000001'], [-1n, '-0.0000000001'],
    [10000000000n, '1'], [-25000000000n, '-2.5'], [123450000n, '0.012345'],
    [90071992547409931234567890n, '9007199254740993.123456789'],
  ]) {
    assert.equal(formatAmount(value), expected);
    assert.equal(parseAmount(formatAmount(value)), value);
  }
  assert.equal(formatAmount(parseAmount('1.20') - parseAmount('3.45')), '-2.25');
  for (const value of ['1', 1, null, undefined]) assert.throws(() => formatAmount(value), TypeError);
});

test('default engine exposes snapshot metadata and resolves known raw catalog names', () => {
  const engine = api().createPricingEngine();
  assert.equal(engine.catalog_version, 1);
  assert.equal(engine.captured_at, '2026-07-19');
  const resolved = engine.resolve('gpt-5.6-terra');
  assert.equal(resolved.raw, 'gpt-5.6-terra');
  assert.equal(resolved.normalized, 'gpt-5.6-terra');
  assert.equal(resolved.price.cache_write, '3.125');
  assert.equal(resolved.price.cache_write_5m, '3.125');
  assert.equal(resolved.price.cache_write_1h, '0');
  assert.equal(resolved.price.currency, 'USD');
});

test('exact aliases win over prefixes and prefixes retain file order, not longest match', () => {
  const engine = api().createPricingEngine(catalog([
    entry({ model: 'exact' }), entry({ model: 'broad' }), entry({ model: 'narrow' }),
  ]), {
    version: 1,
    exact: { 'family-special': 'exact', 'family-missing': 'missing' },
    prefix_families: [
      { prefix: 'family-', model: 'broad' },
      { prefix: 'family-specific-', model: 'narrow' },
    ],
  });
  assert.equal(engine.resolve('family-special').normalized, 'exact');
  assert.equal(engine.resolve('family-specific-date').normalized, 'broad');
  assert.deepEqual(engine.resolve('family-missing'), { raw: 'family-missing', normalized: 'missing', price: null });
});

test('resolution is case-sensitive, does not trim, recurse aliases, or consult Object prototypes', () => {
  const engine = api().createPricingEngine(catalog(), {
    version: 1, exact: { a: 'b', b: 'fixture' }, prefix_families: [],
  });
  assert.deepEqual(engine.resolve('a'), { raw: 'a', normalized: 'b', price: null });
  for (const raw of ['Fixture', ' fixture ', '', '__proto__', 'constructor', 'toString']) {
    assert.deepEqual(engine.resolve(raw), { raw, normalized: raw, price: null });
  }
  assert.throws(() => engine.resolve(null), TypeError);
});

test('known status depends on catalog membership, not on having matched an alias', () => {
  const engine = engineFor();
  const priced = engine.priceEvent(usage({ input_tokens: 1 }));
  assert.equal(priced.cost_status, '官方估算');
  assert.equal(priced.official_cost, '0.000002');
  const unknown = engine.priceEvent(usage({ model_raw: 'unknown', input_tokens: 100 }));
  assert.deepEqual(unknown, {
    model_raw: 'unknown', model_normalized: 'unknown', official_cost: null, actual_cost: null,
    cost_status: '未定价', price_source: null, lines: [],
  });
  const missingAlias = api().createPricingEngine(catalog(), {
    version: 1, exact: { alias: 'absent' }, prefix_families: [{ prefix: 'absent-', model: 'absent' }],
  });
  for (const model_raw of ['alias', 'absent-date']) {
    assert.equal(missingAlias.priceEvent(usage({ model_raw })).cost_status, '未定价');
    assert.equal(missingAlias.priceEvent(usage({ model_raw })).model_normalized, 'absent');
  }
});

test('bundled exact aliases and dated prefixes produce the expected model identities', () => {
  const engine = api().createPricingEngine();
  for (const [raw, normalized] of [
    ['gpt-5.6', 'gpt-5.6-sol'], ['claude-sonnet-4.6', 'claude-sonnet-4-6'],
    ['grok-build-latest', 'grok-4.5'], ['grok-4.5-latest', 'grok-4.5'],
    ['claude-opus-4-6-20260301', 'claude-opus-4-6'],
  ]) {
    const resolved = engine.resolve(raw);
    assert.equal(resolved.normalized, normalized);
    assert.ok(resolved.price);
  }
});

test('one-token fractional prices remain exact and the public breakdown is JSON-safe', () => {
  const result = api().createPricingEngine().priceEvent(usage({
    model_raw: 'gpt-5.6-terra', input_tokens: 1, cache_read_tokens: 1, cache_write_tokens: 1, output_tokens: 1,
  }));
  assert.deepEqual(result, {
    model_raw: 'gpt-5.6-terra', model_normalized: 'gpt-5.6-terra',
    official_cost: '0.000020875', actual_cost: null, cost_status: '官方估算',
    price_source: 'https://developers.openai.com/api/docs/models/gpt-5.6-terra',
    lines: [line('input', 1, '2.5', '0.0000025'), line('cache_read', 1, '0.25', '0.00000025'),
      line('cache_write', 1, '3.125', '0.000003125'), line('output', 1, '15', '0.000015')],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('zero-priced usage is still priced and zero-token events have no lines', () => {
  const engine = engineFor({ per_million: { input: '0', cache_read: '0', output: '0' } });
  assert.equal(engine.priceEvent(usage()).official_cost, '0');
  assert.deepEqual(engine.priceEvent(usage()).lines, []);
  const result = engine.priceEvent(usage({ input_tokens: 1, cache_write_tokens: 1, output_tokens: 1 }));
  assert.equal(result.cost_status, '官方估算');
  assert.equal(result.official_cost, '0');
  assert.deepEqual(result.lines, [line('input', 1, '0', '0'), line('cache_write', 1, '0', '0'), line('output', 1, '0', '0')]);
});

test('long context uses strictly greater-than thresholds and explicit context including zero', () => {
  const engine = api().createPricingEngine();
  for (const [context_tokens, expected] of [[0, '8.5'], [199999, '8.5'], [200000, '8.5'], [200001, '17']]) {
    const result = engine.priceEvent(usage({
      model_raw: 'grok-4.5', context_tokens, input_tokens: 1000000, cache_read_tokens: 1000000, output_tokens: 1000000,
    }));
    assert.equal(result.official_cost, expected);
    assert.equal(result.cost_status, '官方估算');
  }
});

test('fallback context is input plus combined cache read/write, never output or duration splits', () => {
  const engine = engineFor({ long_context: longRule() });
  for (const context_tokens of [undefined, null]) {
    const result = engine.priceEvent(usage({ input_tokens: 1, cache_read_tokens: 50, cache_write_tokens: 50, context_tokens }));
    assert.equal(result.lines[0].unit_price_per_million, '4');
  }
  const boundary = engine.priceEvent(usage({ input_tokens: 1, cache_read_tokens: 49, cache_write_tokens: 50, output_tokens: 1000000 }));
  assert.equal(boundary.lines[0].unit_price_per_million, '2');
  const split = engine.priceEvent(usage({ input_tokens: 1, cache_write_tokens: 99, cache_write_5m_tokens: 99 }));
  assert.equal(split.lines[0].unit_price_per_million, '2');
});

test('long context applies separate multipliers to every bucket, including split and residual cache', () => {
  const result = engineFor({ long_context: longRule() }).priceEvent(usage({
    context_tokens: 101, input_tokens: 1, cache_read_tokens: 1,
    cache_write_tokens: 3, cache_write_5m_tokens: 1, cache_write_1h_tokens: 1, output_tokens: 1,
  }));
  assert.equal(result.official_cost, '0.0000695');
  assert.deepEqual(result.lines, [
    line('input', 1, '4', '0.000004'), line('cache_read', 1, '1.5', '0.0000015'),
    line('cache_write_5m', 1, '16', '0.000016'), line('cache_write_1h', 1, '24', '0.000024'),
    line('cache_write', 1, '12', '0.000012'), line('output', 1, '12', '0.000012'),
  ]);
});

for (const missing of multiplierFields) {
  test(`missing ${missing} defaults to one and flags verification only above threshold`, () => {
    const rule = longRule();
    delete rule[missing];
    const engine = engineFor({ long_context: rule });
    const event = usage({ input_tokens: 1, cache_read_tokens: 1, cache_write_tokens: 1, output_tokens: 1 });
    assert.equal(engine.priceEvent({ ...event, context_tokens: 100 }).cost_status, '官方估算');
    const result = engine.priceEvent({ ...event, context_tokens: 101 });
    assert.equal(result.cost_status, '长上下文价格待确认');
    assert.notEqual(result.official_cost, null);
    const tokenType = missing.replace('_multiplier', '');
    assert.equal(result.lines.find((row) => row.token_type === tokenType).unit_price_per_million, entry().per_million[tokenType]);
  });
}

test('null multiplier is incomplete even for an unused bucket; explicit zero is not missing', () => {
  const rule = { ...longRule(), cache_write_multiplier: null };
  const incomplete = engineFor({ long_context: rule }).priceEvent(usage({ context_tokens: 101, input_tokens: 1 }));
  assert.equal(incomplete.cost_status, '长上下文价格待确认');
  const zero = engineFor({ long_context: { ...longRule(), input_multiplier: '0' } })
    .priceEvent(usage({ context_tokens: 101, input_tokens: 1 }));
  assert.equal(zero.cost_status, '官方估算');
  assert.equal(zero.official_cost, '0');
});

test('split cache buckets bill their own rates and only the positive combined residual', () => {
  const engine = engineFor();
  for (const [combined, expected, residual] of [[100, '0.00044', 50], [50, '0.00029', 0], [40, '0.00029', 0], [0, '0.00029', 0]]) {
    const result = engine.priceEvent(usage({ cache_write_tokens: combined, cache_write_5m_tokens: 5, cache_write_1h_tokens: 45 }));
    assert.equal(result.official_cost, expected);
    assert.deepEqual(result.lines, [
      line('cache_write_5m', 5, '4', '0.00002'), line('cache_write_1h', 45, '6', '0.00027'),
      ...(residual ? [line('cache_write', residual, '3', '0.00015')] : []),
    ]);
  }
  assert.deepEqual(engine.priceEvent(usage({ cache_write_tokens: 100 })).lines, [line('cache_write', 100, '3', '0.0003')]);
});

test('optional cache prices match Rust defaults without using five-minute price for generic residual', () => {
  const rates = { input: '1', cache_read: '0.1', cache_write: '1.25', output: '5' };
  const combined = engineFor({ per_million: rates });
  assert.equal(combined.resolve('fixture').price.cache_write_5m, '1.25');
  assert.equal(combined.resolve('fixture').price.cache_write_1h, '0');
  const splitOnly = engineFor({ per_million: { input: '1', cache_read: '0.1', cache_write_5m: '1.25', cache_write_1h: '2', output: '5' } });
  const result = splitOnly.priceEvent(usage({ cache_write_tokens: 5, cache_write_5m_tokens: 1, cache_write_1h_tokens: 1 }));
  assert.equal(result.official_cost, '0.00000325');
  assert.deepEqual(result.lines[2], line('cache_write', 3, '0', '0'));
  const explicitZero = engineFor({ per_million: { ...rates, cache_write_5m: '0' } });
  assert.equal(explicitZero.resolve('fixture').price.cache_write_5m, '0');
  const explicitNull = engineFor({ per_million: { ...rates, cache_write_5m: null, cache_write_1h: null } });
  assert.equal(explicitNull.resolve('fixture').price.cache_write_5m, '1.25');
});

test('all bundled per-token costs are exact at scale 1e10, with or without long context', () => {
  const { createPricingEngine, parseAmount, formatAmount, SCALE } = api();
  const engine = createPricingEngine();
  const snapshot = JSON.parse(fs.readFileSync(assetPath('pricing-catalog.json'), 'utf8'));
  for (const raw of snapshot.entries) {
    for (const context_tokens of [0, 1000000]) {
      const result = engine.priceEvent(usage({ model_raw: raw.model, context_tokens,
        input_tokens: 1, cache_read_tokens: 1, cache_write_tokens: 3,
        cache_write_5m_tokens: 1, cache_write_1h_tokens: 1, output_tokens: 1,
      }));
      let total = 0n;
      for (const row of result.lines) {
        const price = parseAmount(row.unit_price_per_million);
        assert.equal(price % 1000000n, 0n, `${raw.model}/${row.token_type}`);
        assert.equal(row.amount, formatAmount(price / 1000000n));
        total += parseAmount(row.amount);
      }
      assert.equal(result.official_cost, formatAmount(total));
      assert.ok(total < SCALE);
      assert.equal(result.cost_status, '官方估算');
    }
  }
});

test('large token counts never pass through floating-point money arithmetic', () => {
  const result = api().createPricingEngine().priceEvent(usage({
    model_raw: 'gpt-5.6-terra', context_tokens: 0, cache_write_tokens: Number.MAX_SAFE_INTEGER,
  }));
  assert.equal(result.official_cost, '28147497671.065596875');
});

test('quantization happens after summing exact line amounts, using half-even at scale 1e10', () => {
  const engine = engineFor({ per_million: { input: '0.00006', cache_read: '0.00006', output: '0' } });
  const result = engine.priceEvent(usage({ input_tokens: 1, cache_read_tokens: 1 }));
  assert.deepEqual(result.lines.map((row) => row.amount), ['0.0000000001', '0.0000000001']);
  assert.equal(result.official_cost, '0.0000000001');
  for (const [input, expected] of [
    ['0.00005', '0'], ['0.00015', '0.0000000002'], ['0.00025', '0.0000000002'],
    ['-0.00005', '0'], ['-0.00015', '-0.0000000002'],
  ]) {
    const rounded = engineFor({ per_million: { input, cache_read: '0', output: '0' } });
    assert.equal(rounded.priceEvent(usage({ input_tokens: 1 })).official_cost, expected);
  }
});

test('multiplying tiny fractional unit prices does not round before token multiplication', () => {
  const engine = engineFor({
    per_million: { input: '0.0000000001', cache_read: '0', output: '0' },
    long_context: { ...longRule(), input_multiplier: '1.5' },
  });
  const result = engine.priceEvent(usage({ input_tokens: 2000000, context_tokens: 101 }));
  assert.equal(result.lines[0].unit_price_per_million, '0.00000000015');
  assert.equal(result.official_cost, '0.0000000003');
});

test('factory accepts object or JSON fixtures and snapshots them independently', () => {
  const raw = catalog();
  const aliases = { version: 1, exact: { alias: 'fixture' }, prefix_families: [{ prefix: 'prefix-', model: 'fixture' }] };
  const { createPricingEngine } = api();
  const engine = createPricingEngine(raw, aliases);
  const fromJson = createPricingEngine(JSON.stringify(raw), JSON.stringify(aliases));
  assert.equal(engine.catalog_version, 7);
  assert.equal(engine.captured_at, '2026-09-17');
  assert.deepEqual(engine.resolve('alias'), fromJson.resolve('alias'));
  raw.entries[0].per_million.input = '999';
  aliases.exact.alias = 'missing';
  aliases.prefix_families[0].model = 'missing';
  const resolved = engine.resolve('alias');
  resolved.price.input = '999';
  assert.equal(engine.resolve('alias').price.input, '2');
  assert.equal(engine.resolve('prefix-date').normalized, 'fixture');
  assert.equal(engine.priceEvent(usage({ input_tokens: 1 })).official_cost, '0.000002');
  assert.deepEqual(JSON.parse(JSON.stringify(engine.resolve('fixture'))), engine.resolve('fixture'));
  assert.equal(createPricingEngine(raw).resolve('gpt-5.6').normalized, 'gpt-5.6-sol');
  assert.equal(createPricingEngine(undefined, noAliases).resolve('gpt-5.6').price, null);
});

test('invalid required prices and present optional prices/multipliers fail at construction', () => {
  for (const input of ['', 'bad', '0.00000000001', 1, null, undefined]) {
    assert.throws(() => engineFor({ per_million: { input, cache_read: '0', output: '0' } }));
  }
  assert.throws(() => engineFor({ per_million: { ...entry().per_million, cache_write: '' } }));
  assert.throws(() => engineFor({ long_context: { ...longRule(), input_multiplier: 'invalid' } }));
  assert.throws(() => api().createPricingEngine('{', noAliases), SyntaxError);
});

test('sparse events default missing counts to zero and nonpositive lines are omitted like Rust', () => {
  const engine = engineFor();
  assert.deepEqual(engine.priceEvent({ model_raw: 'fixture' }).lines, []);
  assert.deepEqual(engine.priceEvent(usage({ input_tokens: -1, output_tokens: 1 })).lines, [line('output', 1, '8', '0.000008')]);
  for (const value of [NaN, Infinity, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => engine.priceEvent(usage({ input_tokens: value })), /safe integer/i);
    assert.throws(() => engine.priceEvent(usage({ context_tokens: value })), /safe integer/i);
  }
});
