import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildMasterGridDocDef, buildTeachersDocDef, splitEvenly } from '../src/exports/pdfDocBuilder.ts';

const require = createRequire(import.meta.url);
// Use pdfmake's browser bundle with vfs_fonts inside Node (works cleanly with pdfmake v0.2.x)
const pdfMake = require('pdfmake/build/pdfmake.js');
const pdfFonts = require('pdfmake/build/vfs_fonts.js');
pdfMake.vfs = pdfFonts.pdfMake ? pdfFonts.pdfMake.vfs : pdfFonts.vfs;

const SCRATCH_DIR = 'C:\\Users\\AKAN\\.gemini\\antigravity\\brain\\0048ffaf-81d4-4226-8d10-73a67ff49bef\\scratch';
const solvedPath = path.join(SCRATCH_DIR, 'solved_30x45.json');
const { input: full30Input, placements: full30Placements } = JSON.parse(
  fs.readFileSync(solvedPath, 'utf-8'),
);

function subsetBySections(input, placements, sectionIds, schoolName) {
  const secSet = new Set(sectionIds);
  const sections = input.sections.filter((s) => secSet.has(s.id));
  const shiftIds = new Set(sections.map((s) => s.shiftId));
  const shifts = input.shifts.filter((sh) => shiftIds.has(sh.id));
  const filteredPlacements = placements
    .filter((p) => p.sectionIds.some((sid) => secSet.has(sid)))
    .map((p) => ({
      ...p,
      sectionIds: p.sectionIds.filter((sid) => secSet.has(sid)),
    }));
  return {
    input: {
      ...input,
      schoolName,
      shifts,
      sections,
    },
    placements: filteredPlacements,
  };
}

function writePdf(docDef, outPath) {
  return new Promise((resolve, reject) => {
    try {
      const pdfDoc = pdfMake.createPdf(docDef);
      pdfDoc.getBuffer((buffer) => {
        fs.writeFileSync(outPath, buffer);
        resolve(outPath);
      });
    } catch (err) {
      reject(err);
    }
  });
}

// Verify even-splitting logic
console.log('splitEvenly checks:', {
  n4: splitEvenly([1, 2, 3, 4], 7).map((c) => c.length),
  n8: splitEvenly(Array.from({ length: 8 }), 7).map((c) => c.length),
  n12: splitEvenly(Array.from({ length: 12 }), 7).map((c) => c.length),
  n18: splitEvenly(Array.from({ length: 18 }), 7).map((c) => c.length),
  n30: splitEvenly(Array.from({ length: 30 }), 7).map((c) => c.length),
});

// 1. 4-class test PDF (4 sections from Morning shift -> 1 page)
const morningSecs = full30Input.sections.filter((s) => s.shiftId === full30Input.shifts[0].id);
const afternoonSecs = full30Input.sections.filter((s) => s.shiftId === full30Input.shifts[1].id);

const case4 = subsetBySections(
  full30Input,
  full30Placements,
  morningSecs.slice(0, 4).map((s) => s.id),
  'Slotify Demo School — 4 Classes',
);
const doc4 = buildMasterGridDocDef(
  case4.input,
  case4.placements,
  case4.input.shifts.map((s) => s.id),
  { colorMode: 'color' },
);
await writePdf(doc4, path.join(SCRATCH_DIR, 'test_4_classes.pdf'));
console.log('Wrote test_4_classes.pdf');

// 2. 12-class test PDF (12 sections from Afternoon shift -> 2 balanced pages of 6 + 6)
const case12 = subsetBySections(
  full30Input,
  full30Placements,
  afternoonSecs.slice(0, 12).map((s) => s.id),
  'Slotify Demo School — 12 Classes',
);
const doc12 = buildMasterGridDocDef(
  case12.input,
  case12.placements,
  case12.input.shifts.map((s) => s.id),
  { colorMode: 'color' },
);
await writePdf(doc12, path.join(SCRATCH_DIR, 'test_12_classes.pdf'));
console.log('Wrote test_12_classes.pdf');

// 3. 30-class test PDF (full 2-shift school: 18 Morning [6+6+6] + 12 Afternoon [6+6] = 5 pages)
const doc30 = buildMasterGridDocDef(
  full30Input,
  full30Placements,
  full30Input.shifts.map((s) => s.id),
  { colorMode: 'color' },
);
await writePdf(doc30, path.join(SCRATCH_DIR, 'test_30_classes.pdf'));
console.log('Wrote test_30_classes.pdf');

// 4. Teacher-wise test PDF (2 teachers: regular + guest)
const regularTeacher = full30Input.teachers.find((t) => !t.isGuest);
const guestTeacher = full30Input.teachers.find((t) => t.isGuest);
const teacherIds = [regularTeacher?.id, guestTeacher?.id].filter(Boolean);
const docTeacher = buildTeachersDocDef(full30Input, full30Placements, teacherIds, {
  colorMode: 'color',
});
await writePdf(docTeacher, path.join(SCRATCH_DIR, 'test_teacher_wise.pdf'));
console.log('Wrote test_teacher_wise.pdf');
