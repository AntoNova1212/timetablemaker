import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSchedule } from '../src/engine/validator.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const suitePath = path.resolve(__dirname, '../../shared/validation-test-cases.json');
const suite = JSON.parse(fs.readFileSync(suitePath, 'utf-8'));

let passed = 0;
for (const c of suite.cases) {
  const input = structuredClone(suite.baseInput);
  Object.assign(input, c.inputOverrides ?? {});
  const { hardViolations, softWarnings } = validateSchedule(input, c.placements ?? []);
  const gotHard = Array.from(new Set(hardViolations.map((i) => i.code))).sort();
  const gotSoft = Array.from(new Set(softWarnings.map((i) => i.code))).sort();
  const expHard = [...c.expectedHardCodes].sort();
  const expSoft = [...c.expectedSoftCodes].sort();

  assert.deepEqual(
    gotHard,
    expHard,
    `Case '${c.name}' hard mismatch: got ${JSON.stringify(gotHard)}, expected ${JSON.stringify(expHard)}`,
  );
  assert.deepEqual(
    gotSoft,
    expSoft,
    `Case '${c.name}' soft mismatch: got ${JSON.stringify(gotSoft)}, expected ${JSON.stringify(expSoft)}`,
  );
  console.log(`PASS [TS] ${c.name}`);
  passed += 1;
}
console.log(`\nAll ${passed}/${suite.cases.length} shared TypeScript validator cases passed.`);
