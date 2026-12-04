export function parseLocaleNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const normalized = String(value ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

export function isNumericAnswerCorrect(actual, expected, tolerance = 0.01) {
  return Number.isFinite(actual) && Number.isFinite(expected) &&
    Number.isFinite(tolerance) && tolerance >= 0 && Math.abs(actual - expected) <= tolerance;
}

export function isAnswerCorrect(type, response, expected, tolerance = 0.01) {
  if (type === 'numeric') {
    return isNumericAnswerCorrect(parseLocaleNumber(response), expected, tolerance);
  }
  if (type === 'multi') {
    return Array.isArray(response) && Array.isArray(expected) &&
      response.length === expected.length && response.every((item) => expected.includes(item));
  }
  if (type === 'choice' || type === 'truefalse') {
    const selected = response && typeof response === 'object' ? response.choice : response;
    return selected === expected;
  }
  return null;
}

export function demandQuantity(price) {
  if (!Number.isFinite(price) || price < 0) return null;
  return Math.max(0, -10 * price + 12);
}

export function directPriceElasticity(quantityOld, quantityChange, priceOld, priceChange) {
  if (![quantityOld, quantityChange, priceOld, priceChange].every(Number.isFinite) || quantityOld <= 0 || priceOld <= 0) return null;
  return (quantityChange / quantityOld) / (priceChange / priceOld);
}

export function breakEvenQuantity(fixedCosts, price, variableUnitCost) {
  if (![fixedCosts, price, variableUnitCost].every(Number.isFinite) || fixedCosts < 0 || price <= variableUnitCost) return null;
  return fixedCosts / (price - variableUnitCost);
}

export function linearCostSummary(fixedCosts, variableUnitCost, quantity) {
  if (![fixedCosts, variableUnitCost, quantity].every(Number.isFinite) || fixedCosts < 0 || variableUnitCost < 0 || quantity < 0) return null;
  const variableTotal = variableUnitCost * quantity;
  const total = fixedCosts + variableTotal;
  return {
    variableTotal,
    total,
    averageTotal: quantity > 0 ? total / quantity : null,
    averageVariable: quantity > 0 ? variableTotal / quantity : null,
    averageFixed: quantity > 0 ? fixedCosts / quantity : null
  };
}

export function linearEquilibrium(offerSlope, offerIntercept, demandSlope, demandIntercept) {
  if (![offerSlope, offerIntercept, demandSlope, demandIntercept].every(Number.isFinite) || offerSlope === demandSlope) return null;
  const price = (demandIntercept - offerIntercept) / (offerSlope - demandSlope);
  const quantity = offerSlope * price + offerIntercept;
  if (price < 0 || quantity < 0) return null;
  return { price, quantity };
}

export function makeReviewDate(date, days) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(days) || days < 0) return null;
  const value = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(value.getTime())) return null;
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function normalizeAttempt(record) {
  return {
    attempts: Math.max(0, Number(record?.attempts) || 0),
    interval: Math.max(0, Number(record?.interval) || 0),
    due: /^\d{4}-\d{2}-\d{2}$/.test(record?.due || '') ? record.due : '',
    lastRating: ['correct', 'unsure', 'wrong', 'pending'].includes(record?.lastRating) ? record.lastRating : 'pending',
    lastResponse: typeof record?.lastResponse === 'string' ? record.lastResponse.slice(0, 5000) : '',
    correct: record?.correct === true
  };
}

export function readProgress(storage, key) {
  const value = storage.getItem(key);
  return value === null ? null : JSON.parse(value);
}

export function writeProgress(storage, key, value) {
  storage.setItem(key, JSON.stringify(value));
}
