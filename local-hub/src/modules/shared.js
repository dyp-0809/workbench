const crypto = require('node:crypto');

function createId() {
  return crypto.randomUUID();
}

function asIso(value, fallback = new Date()) {
  const date = value ? new Date(value) : fallback;
  if (!Number.isFinite(date.getTime())) throw new Error('日期无效。');
  return date.toISOString();
}

function parseJson(value, fallback) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {

    return fallback;
  }
}

function normalizePromptText(value, maxLength) {
  return String(value ?? '').trim().normalize('NFKC').slice(0, maxLength);
}

module.exports = { createId, asIso, parseJson, normalizePromptText };
