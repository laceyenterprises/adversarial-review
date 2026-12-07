#!/usr/bin/env node
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataModel = resolve(root, 'docs/data-model');

function readJson(file) {
  try {
    return JSON.parse(readFileSync(resolve(dataModel, file), 'utf8'));
  } catch (error) {
    throw new Error(`${file}: ${error.message}`, { cause: error });
  }
}

function requireObject(value, label) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
}

function requireString(value, label) {
  assert.equal(typeof value, 'string', `${label} must be a string`);
  assert.ok(value.trim().length > 0, `${label} must not be empty`);
}

function validateRecords(records, label, { key = 'id', partial = false } = {}) {
  assert.ok(Array.isArray(records), `${label} must be an array`);
  const keys = new Set();
  for (const [index, record] of records.entries()) {
    const recordLabel = `${label}[${index}]`;
    requireObject(record, recordLabel);
    requireString(record[key], `${recordLabel}.${key}`);
    assert.ok(!keys.has(record[key]), `${label}: duplicate ${key} ${record[key]}`);
    keys.add(record[key]);
    validateFields(record, `${recordLabel} (${record[key]})`, partial);
  }
}

function validateFields(entry, label, partial) {
  for (const key of ['title', 'path', 'store', 'schemaSurface', 'owner']) {
    if (!partial || entry[key] !== undefined) requireString(entry[key], `${label}.${key}`);
  }
  if (entry.relatedSchemaSurfaces !== undefined) {
    assert.ok(Array.isArray(entry.relatedSchemaSurfaces), `${label}.relatedSchemaSurfaces must be an array`);
    for (const surface of entry.relatedSchemaSurfaces) {
      requireString(surface, `${label}.relatedSchemaSurfaces entry`);
    }
  }
}

const catalog = readJson('catalog.json');
requireObject(catalog, 'catalog.json');
assert.equal(catalog.version, 1, 'catalog.version must be 1');
validateRecords(catalog.entries, 'catalog.json entries');
for (const entry of catalog.entries) {
  assert.ok(existsSync(resolve(root, entry.path)), `${entry.id}.path does not exist`);
  assert.ok(existsSync(resolve(root, entry.schemaSurface)), `${entry.id}.schemaSurface does not exist`);
  for (const surface of entry.relatedSchemaSurfaces ?? []) {
    assert.ok(existsSync(resolve(root, surface)), `${entry.id}.related schema surface does not exist: ${surface}`);
  }
}

const fragmentDir = resolve(dataModel, 'catalog.d');
const fragments = existsSync(fragmentDir) ? readdirSync(fragmentDir).filter(name => name.endsWith('.json')) : [];
for (const name of fragments.sort()) {
  const file = `catalog.d/${name}`;
  const fragment = readJson(file);
  requireObject(fragment, file);
  if (fragment.version !== undefined) assert.equal(fragment.version, 1, `${file}: version must be 1`);
  const hasEntries = Object.hasOwn(fragment, 'entries');
  const hasDomains = Object.hasOwn(fragment, 'domains');
  assert.ok(hasEntries !== hasDomains, `${file}: expected an entries or domains array`);

  // Fragments can patch an ID from another file or describe a legacy domain.
  // Historical fragments can reference retired paths. The generated catalog
  // above is the current inventory and owns the path existence checks.
  if (hasEntries) {
    validateRecords(fragment.entries, `${file} entries`, { partial: true });
  } else {
    validateRecords(fragment.domains, `${file} domains`, { key: 'title' });
  }
}

const reviewLatencyDocPath = resolve(root, 'docs/data-model/review-latency-events.md');
const reviewLatencyWriterPath = resolve(root, 'src/review-latency-event-writer.mjs');
const reviewLatencyReportPath = resolve(root, 'src/review-latency-report.mjs');
const reviewLatencyDoc = readFileSync(reviewLatencyDocPath, 'utf8');
const reviewLatencyWriterSource = readFileSync(reviewLatencyWriterPath, 'utf8');
const reviewLatencyReportSource = readFileSync(reviewLatencyReportPath, 'utf8');
const eventTypesMatch = reviewLatencyWriterSource.match(/const REVIEW_LATENCY_EVENT_TYPES = Object\.freeze\(new Set\(\[([\s\S]*?)\]\)\);/);
assert.ok(eventTypesMatch, 'REVIEW_LATENCY_EVENT_TYPES set must be parseable');
const codeEventTypes = [...eventTypesMatch[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
const reportEventTypesMatch = reviewLatencyReportSource.match(/const EVENT_TYPES = Object\.freeze\(\[([\s\S]*?)\]\);/);
assert.ok(reportEventTypesMatch, 'review-latency-report EVENT_TYPES list must be parseable');
const reportEventTypes = [...reportEventTypesMatch[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
const stageMapMatch = reviewLatencyWriterSource.match(/const REVIEW_LATENCY_EVENT_STAGE_BY_TYPE = Object\.freeze\(\{([\s\S]*?)\}\);/);
assert.ok(stageMapMatch, 'REVIEW_LATENCY_EVENT_STAGE_BY_TYPE map must be parseable');
const stageMapEventTypes = [...stageMapMatch[1].matchAll(/(?:^|,)\s*([a-zA-Z0-9_]+):\s*'[^']+'/gm)].map((match) => match[1]);
const eventContractMatch = reviewLatencyDoc.match(/## Event contract[\s\S]*?reported by `collectReviewLatencyReport`:\n\n([\s\S]*?)\n\n/);
assert.ok(eventContractMatch, 'review-latency-events.md Event contract list must be parseable');
const docEventTypes = [...eventContractMatch[1].matchAll(/^- `([^`]+)`$/gm)].map((match) => match[1]);
assert.deepEqual(
  docEventTypes,
  codeEventTypes,
  'review-latency-events.md event type list must match REVIEW_LATENCY_EVENT_TYPES'
);
assert.deepEqual(
  reportEventTypes,
  codeEventTypes,
  'review-latency-report EVENT_TYPES must match REVIEW_LATENCY_EVENT_TYPES'
);
assert.deepEqual(
  stageMapEventTypes,
  codeEventTypes,
  'REVIEW_LATENCY_EVENT_STAGE_BY_TYPE keys must match REVIEW_LATENCY_EVENT_TYPES'
);

console.log(`validated ${catalog.entries.length} data-model catalog entries and ${fragments.length} fragments`);
