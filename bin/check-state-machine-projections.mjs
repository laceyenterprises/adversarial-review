import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSourceProjections } from '../src/state-machine-projections.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => readFileSync(resolve(root, file), 'utf8');

try {
  checkSourceProjections(JSON.parse(read('state-machines.json')), read);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
