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
  const resolveCache = new Map();
  const MAX_RESOLVE_CACHE = 4096;

  function resolvePrepared(rawModel) {
    stringField(rawModel, 'rawModel');
    let hit = resolveCache.get(rawModel);
    if (hit === undefined) {
      let normalized = exactAliases.get(rawModel);
      if (normalized === undefined) {
        for (let i = 0; i < prefixAliases.length; i++) {
          if (rawModel.startsWith(prefixAliases[i].prefix)) {
            normalized = prefixAliases[i].model;
            break;
          }
        }
        if (normalized === undefined) normalized = rawModel;
      }
      hit = { raw: rawModel, normalized, prepared: entries.get(normalized) ?? null };
      if (resolveCache.size < MAX_RESOLVE_CACHE) resolveCache.set(rawModel, hit);
    }
    return hit;
  }

  function resolve(rawModel) {
    const hit = resolvePrepared(rawModel);
    const found = hit.prepared?.price;
    return {
      raw: hit.raw,
      normalized: hit.normalized,
      // Match Rust's cloned PriceEntry without exposing internal BigInts or
      // allowing a consumer to mutate the engine's price snapshot.
      price: found ? { ...found, long_context: found.long_context ? { ...found.long_context } : null } : null,
    };
  }

  function priceEvent(event) {
    const hit = resolvePrepared(event.model_raw);
    const prepared = hit.prepared;
    const result = {
      model_raw: hit.raw,
      model_normalized: hit.normalized,
      official_cost: null,
      actual_cost: null,
      cost_status: '未定价',
      price_source: null,
      lines: [],
    };
    if (!prepared) return result;

    const cInput = tokenCount(event.input_tokens ?? 0, 'input_tokens');
    const cCacheRead = tokenCount(event.cache_read_tokens ?? 0, 'cache_read_tokens');
    const cCacheWrite = tokenCount(event.cache_write_tokens ?? 0, 'cache_write_tokens');
    const cCacheWrite5m = tokenCount(event.cache_write_5m_tokens ?? 0, 'cache_write_5m_tokens');
    const cCacheWrite1h = tokenCount(event.cache_write_1h_tokens ?? 0, 'cache_write_1h_tokens');
    const cOutput = tokenCount(event.output_tokens ?? 0, 'output_tokens');
    const contextTokens = event.context_tokens == null
      ? cInput + cCacheRead + cCacheWrite
      : tokenCount(event.context_tokens, 'context_tokens');
    const { price, rates, rule } = prepared;
    const longRule = rule && contextTokens > rule.threshold_tokens ? rule : null;
    result.cost_status = longRule
      && (longRule.input_multiplier == null || longRule.cache_read_multiplier == null
        || longRule.cache_write_multiplier == null || longRule.output_multiplier == null)
      ? '长上下文价格待确认' : '官方估算';
    result.price_source = price.source_url;

    // Keep price * multiplier at scale 1e20, then multiply by the token count
    // before any division. The event total is rounded from exact numerators,
    // not from already-rounded lines. Unit prices retain the exact product.
    const amountDenominator = SCALE * TOKENS_PER_MILLION;
    let totalNumerator = 0n;
    function pushLine(type, tokens, multField) {
      if (tokens <= 0n) return;
      const unitPrice = rates[type] * (longRule?.[multField] ?? SCALE);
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

    pushLine('input', cInput, 'input_multiplier');
    pushLine('cache_read', cCacheRead, 'cache_read_multiplier');
    pushLine('cache_write_5m', cCacheWrite5m, 'cache_write_multiplier');
    pushLine('cache_write_1h', cCacheWrite1h, 'cache_write_multiplier');
    const durationTokens = cCacheWrite5m + cCacheWrite1h;
    if (durationTokens === 0n) {
      pushLine('cache_write', cCacheWrite, 'cache_write_multiplier');
    } else if (cCacheWrite > durationTokens) {
      // Combined totals in older logs can exceed the supplied duration split.
      pushLine('cache_write', cCacheWrite - durationTokens, 'cache_write_multiplier');
    }
    pushLine('output', cOutput, 'output_multiplier');
    result.official_cost = formatAmount(roundedQuotient(totalNumerator, amountDenominator));
    return result;
  }

  return { resolve, priceEvent, catalog_version: catalog.version, captured_at: capturedAt };
}

module.exports = { SCALE, parseAmount, formatAmount, createPricingEngine };
