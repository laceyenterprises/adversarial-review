#!/usr/bin/env node
// ONS-07: vendor the CFG outputs that agent-os generates (ONS-02) into
// src/generated/: config.schema.json (the JSON Schema) and config.env.json
// (the env alias table). Usage:
//   node scripts/sync-cfg-schema.mjs <agent-os-root> [--custody-only] [--check]
// The custody section has its own generated file so it can be refreshed
// independently. --check compares the selected outputs by parsed equality.
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const roots = args.filter(arg => !arg.startsWith('--'));
const [root] = roots;
const check = args.includes('--check');
const custodyOnly = args.includes('--custody-only');
if (roots.length !== 1 || args.some(arg => arg.startsWith('--') && !['--check', '--custody-only'].includes(arg))) {
  process.stderr.write('usage: sync-cfg-schema.mjs <agent-os-root> [--custody-only] [--check]\n');
  process.exit(2);
}
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const schema = read(join(root, 'platform/contracts/generated/config.schema.json'));
const custody = schema.properties.factory_custody;
if (!custody) throw new Error('Agent OS schema is missing factory_custody');
delete schema.properties.factory_custody;
const outputs = new Map([['factory-custody.schema.json', custody]]);
if (!custodyOnly) {
  outputs.set('config.schema.json', schema);
  outputs.set('config.env.json', read(join(root, 'platform/contracts/generated/config.env.json')));
}
let drift = false;
for (const [name, source] of outputs) {
  const target = new URL(`../src/generated/${name}`, import.meta.url);
  if (check) {
    const same = isDeepStrictEqual(source, read(target));
    drift ||= !same;
    process.stdout.write(`${name}: ${same ? 'in sync' : 'DRIFT'}\n`);
  } else {
    writeFileSync(target, `${JSON.stringify(source, null, 2)}\n`);
    process.stdout.write(`wrote ${fileURLToPath(target)}\n`);
  }
}
process.exit(drift ? 1 : 0);
