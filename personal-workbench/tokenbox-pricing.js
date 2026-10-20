'use strict';

const SCALE = 10000000000n;
const SCALE_DIGITS = 10;
const TOKENS_PER_MILLION = 1000000n;
const MAX_AMOUNT = 79228162514264337593543950335n * SCALE;
const TOKEN_TYPES = ['input', 'cache_read', 'cache_write', 'cache_write_5m', 'cache_write_1h', 'output'];
const MULTIPLIER_FIELDS = ['input_multiplier', 'cache_read_multiplier', 'cache_write_multiplier', 'output_multiplier'];

// Exact conversion only: callers must not silently lose sub-scale relay amounts.
// Signed values are needed for reconciliation deltas; relay validates nonnegativity.
function parseAmount(value) {
  if (typeof value !== 'string') throw new TypeError('Amount must be a decimal string');
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match || match[0] !== value) throw new TypeError('Invalid decimal amount');
  const integer = match[2].replace(/^0+/, '') || '0';
  const fraction = (match[3] || '').replace(/0+$/, '');
  if (fraction.length > SCALE_DIGITS || integer.length > 29) {
    throw new RangeError('Decimal amount is outside the supported range or precision');
  }
  const amount = BigInt(integer) * SCALE + BigInt(fraction.padEnd(SCALE_DIGITS, '0'));
  if (amount > MAX_AMOUNT) throw new RangeError('Decimal amount exceeds the Rust decimal range');
  return match[1] === '-' ? -amount : amount;
}

function formatFixed(value, digits) {
  const negative = value < 0n;
  const text = (negative ? -value : value).toString().padStart(digits + 1, '0');
  const fraction = text.slice(-digits).replace(/0+$/, '');
  return `${negative ? '-' : ''}${text.slice(0, -digits)}${fraction ? `.${fraction}` : ''}`;
}

function formatAmount(value) {
  if (typeof value !== 'bigint') throw new TypeError('Amount must be a BigInt');
  return formatFixed(value, SCALE_DIGITS);
}

// rust_decimal's default midpoint strategy: nearest, ties to even. All bundled
// rates are exact at SCALE; this only rounds higher-precision injected tariffs.
function roundedQuotient(numerator, denominator) {
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  let quotient = magnitude / denominator;
  const twiceRemainder = (magnitude % denominator) * 2n;
  if (twiceRemainder > denominator || (twiceRemainder === denominator && quotient % 2n !== 0n)) {
    quotient += 1n;
  }
  return negative ? -quotient : quotient;
}

function tokenCount(value, field) {
  if (!Number.isSafeInteger(value)) throw new TypeError(`${field} must be a safe integer`);
  return BigInt(value);
}

function stringField(value, field) {
  if (typeof value !== 'string') throw new TypeError(`${field} must be a string`);
  return value;
}

function prepareEntry(raw) {
  const values = raw.per_million;
  const rates = {
    input: parseAmount(values.input),
    cache_read: parseAmount(values.cache_read),
    cache_write: parseAmount(values.cache_write ?? '0'),
    cache_write_5m: parseAmount(values.cache_write_5m ?? values.cache_write ?? '0'),
    cache_write_1h: parseAmount(values.cache_write_1h ?? '0'),
    output: parseAmount(values.output),
  };
  let rule = null;
  let publicRule = null;
  if (raw.long_context != null) {
    const source = raw.long_context;
    rule = { threshold_tokens: tokenCount(source.threshold_tokens, 'threshold_tokens') };
    publicRule = { threshold_tokens: source.threshold_tokens };
    for (const field of MULTIPLIER_FIELDS) {
      rule[field] = source[field] == null ? null : parseAmount(source[field]);
      publicRule[field] = rule[field] == null ? null : formatAmount(rule[field]);
    }
  }
  const price = {
    model: stringField(raw.model, 'model'),
    provider_family: stringField(raw.provider_family, 'provider_family'),
    currency: stringField(raw.currency, 'currency'),
    ...Object.fromEntries(TOKEN_TYPES.map((type) => [type, formatAmount(rates[type])])),
    long_context: publicRule,
    source_url: stringField(raw.source_url, 'source_url'),
    source_note: stringField(raw.source_note, 'source_note'),
  };
  return { price, rates, rule };
}

// Defaults are independent, versioned workbench assets. No TokenBox installation,
// station pricing, filesystem paths from callers, or Electron APIs are needed.
function createPricingEngine(
  catalog = require('./assets/tokenbox/pricing-catalog.json'),
  aliases = require('./assets/tokenbox/pricing-aliases.json'),
) {
  if (typeof catalog === 'string') catalog = JSON.parse(catalog);
  if (typeof aliases === 'string') aliases = JSON.parse(aliases);
  if (!catalog || !Number.isSafeInteger(catalog.version) || catalog.version < 0 || !Array.isArray(catalog.entries)) {
    throw new TypeError('Invalid pricing catalog');
  }
  const capturedAt = stringField(catalog.captured_at, 'captured_at');
  if (!aliases || !aliases.exact || typeof aliases.exact !== 'object' || Array.isArray(aliases.exact)
    || !Array.isArray(aliases.prefix_families)) {
    throw new TypeError('Invalid pricing aliases');
  }
  const entries = new Map();
  for (const raw of catalog.entries) {
    const prepared = prepareEntry(raw);
    entries.set(prepared.price.model, prepared);
  }
  const exactAliases = new Map(Object.entries(aliases.exact).map(([raw, model]) => [raw, stringField(model, 'alias model')]));
  const prefixAliases = aliases.prefix_families.map((alias) => ({
    prefix: stringField(alias.prefix, 'alias prefix'),
    model: stringField(alias.model, 'alias model'),
  }));

  function resolve(rawModel) {
    stringField(rawModel, 'rawModel');
    const normalized = exactAliases.get(rawModel)
      ?? prefixAliases.find((alias) => rawModel.startsWith(alias.prefix))?.model
      ?? rawModel;
    const found = entries.get(normalized)?.price;
    return {
      raw: rawModel,
      normalized,
      // Match Rust's cloned PriceEntry without exposing internal BigInts or
      // allowing a consumer to mutate the engine's price snapshot.
      price: found ? { ...found, long_context: found.long_context ? { ...found.long_context } : null } : null,
    };
  }

  function priceEvent(event) {
    const identity = resolve(event.model_raw);
    const prepared = entries.get(identity.normalized);
    const result = {
      model_raw: identity.raw,
      model_normalized: identity.normalized,
      official_cost: null,
      actual_cost: null,
      cost_status: '未定价',
      price_source: null,
      lines: [],
    };
    if (!prepared) return result;

    const counts = Object.fromEntries(TOKEN_TYPES.map((type) => [
      type, tokenCount(event[`${type}_tokens`] ?? 0, `${type}_tokens`),
    ]));
    const contextTokens = event.context_tokens == null
      ? counts.input + counts.cache_read + counts.cache_write
      : tokenCount(event.context_tokens, 'context_tokens');
    const { price, rates, rule } = prepared;
    const longRule = rule && contextTokens > rule.threshold_tokens ? rule : null;
    result.cost_status = longRule && MULTIPLIER_FIELDS.some((field) => longRule[field] == null)
      ? '长上下文价格待确认' : '官方估算';
    result.price_source = price.source_url;

    // Keep price * multiplier at scale 1e20, then multiply by the token count
    // before any division. The event total is rounded from exact numerators,
    // not from already-rounded lines. Unit prices retain the exact product.
    const amountDenominator = SCALE * TOKENS_PER_MILLION;
    let totalNumerator = 0n;
    function pushLine(type, tokens) {
      if (tokens <= 0n) return;
      const field = type.startsWith('cache_write') ? 'cache_write_multiplier' : `${type}_multiplier`;
      const unitPrice = rates[type] * (longRule?.[field] ?? SCALE);
      const numerator = tokens * unitPrice;
      const jsonTokens = Number(tokens);
      tokenCount(jsonTokens, `${type}_tokens`);
      result.lines.push({
        token_type: type,
        tokens: jsonTokens,
        unit_price_per_million: formatFixed(unitPrice, SCALE_DIGITS * 2),
        amount: formatAmount(roundedQuotient(numerator, amountDenominator)),
      });
      totalNumerator += numerator;
    }

    pushLine('input', counts.input);
    pushLine('cache_read', counts.cache_read);
    pushLine('cache_write_5m', counts.cache_write_5m);
    pushLine('cache_write_1h', counts.cache_write_1h);
    const durationTokens = counts.cache_write_5m + counts.cache_write_1h;
    if (durationTokens === 0n) {
      pushLine('cache_write', counts.cache_write);
    } else if (counts.cache_write > durationTokens) {
      // Combined totals in older logs can exceed the supplied duration split.
      pushLine('cache_write', counts.cache_write - durationTokens);
    }
    pushLine('output', counts.output);
    result.official_cost = formatAmount(roundedQuotient(totalNumerator, amountDenominator));
    return result;
  }

  return { resolve, priceEvent, catalog_version: catalog.version, captured_at: capturedAt };
}

module.exports = { SCALE, parseAmount, formatAmount, createPricingEngine };
