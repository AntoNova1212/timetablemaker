import assert from 'node:assert/strict';
import { createStarterTimetable } from '../src/presets/boardPresets.ts';
import {
  addNextSectionForGrade,
  getStreamBalanceNotices,
  hasGradeEditedData,
  removeGradeAndItsData,
  selectGradeWithAutoSections,
} from '../src/engine/sectionManager.ts';
import { buildFriendlyDiagnostics } from '../src/engine/friendlyDiagnostics.ts';

// Test 1: Selecting a grade auto-creates Section A with board default subjects
{
  const base = createStarterTimetable('CBSE');
  assert.ok(!base.sections.some((s) => s.grade === '7'));

  const with7 = selectGradeWithAutoSections(base, '7');
  const g7Secs = with7.sections.filter((s) => s.grade === '7');
  assert.equal(g7Secs.length, 1, 'Selecting Class 7 should auto-create exactly 1 section');
  assert.equal(g7Secs[0].name, '7-A');

  const g7Reqs = with7.requirements.filter((r) => r.sectionId === g7Secs[0].id);
  assert.ok(g7Reqs.length >= 6, 'Auto-created 7-A should receive CBSE default subjects');
  assert.ok(g7Reqs.some((r) => r.subjectId === 'sub_math'));
  assert.ok(g7Reqs.some((r) => r.subjectId === 'sub_eng'));
  console.log('PASS [TS] auto_create_section_A_with_board_defaults');
}

// Test 2: Adding sections B, C copies existing section's subjects
{
  let data = selectGradeWithAutoSections(createStarterTimetable('CBSE'), '8');
  const secA = data.sections.find((s) => s.name === '8-A');
  assert.ok(secA);

  // Customize 8-A: add a custom double-period lab and change a split
  data = {
    ...data,
    requirements: data.requirements.map((r) =>
      r.sectionId === secA.id && r.subjectId === 'sub_art'
        ? { ...r, daysPerWeek: 2, pinToSaturday: true }
        : r,
    ),
  };

  const { nextInput: withB, createdSection: secB } = addNextSectionForGrade(data, '8');
  assert.equal(secB.name, '8-B');
  const reqsA = withB.requirements.filter((r) => r.sectionId === secA.id);
  const reqsB = withB.requirements.filter((r) => r.sectionId === secB.id);
  assert.equal(reqsB.length, reqsA.length, '8-B must copy all subjects from 8-A');
  const artB = reqsB.find((r) => r.subjectId === 'sub_art');
  assert.equal(artB?.daysPerWeek, 2);
  assert.equal(artB?.pinToSaturday, true);

  const { createdSection: secC } = addNextSectionForGrade(withB, '8');
  assert.equal(secC.name, '8-C');
  console.log('PASS [TS] add_next_section_copies_existing_subjects');
}

// Test 3: Deselecting a grade detects edited data and removes cleanly after confirmation
{
  let data = selectGradeWithAutoSections(createStarterTimetable('CBSE'), '6');
  // Add section 6-B -> counts as edited data requiring confirmation
  const { nextInput: withB } = addNextSectionForGrade(data, '6');
  const check = hasGradeEditedData(withB, '6');
  assert.equal(check.hasEdits, true);
  assert.equal(check.sectionCount, 2);

  const afterRemove = removeGradeAndItsData(withB, '6');
  assert.equal(afterRemove.sections.filter((s) => s.grade === '6').length, 0);
  assert.ok(!(afterRemove.gradesOffered ?? []).includes('6'));
  console.log('PASS [TS] deselect_grade_edit_detection_and_cleanup');
}

// Test 4: Selecting Class 11 auto-creates Science (PCM), Science (PCB), Commerce streams + sync & common groups
{
  const base = createStarterTimetable('CBSE');
  const with11 = selectGradeWithAutoSections(base, '11');
  const g11Secs = with11.sections.filter((s) => s.grade === '11');
  assert.equal(g11Secs.length, 3);
  assert.deepEqual(
    g11Secs.map((s) => s.streamName),
    ['Science (PCM)', 'Science (PCB)', 'Commerce'],
  );

  // Verify synchronized stream blocks (ssync_11_1..4) exist across all 3 streams
  const sync1 = with11.requirements.filter((r) => r.streamSyncGroupId === 'ssync_11_1');
  assert.equal(sync1.length, 3);

  // Verify Common English & PE cover all 3 streams as COMMON_STREAM combined groups
  const commonGroups = with11.electiveGroups.filter(
    (g) => g.groupKind === 'COMMON_STREAM' && g.sectionIds.includes('sec_11_pcm'),
  );
  assert.equal(commonGroups.length, 2);
  assert.equal(commonGroups[0].sectionIds.length, 3);

  // Remove 1 subject from Commerce -> must report unequal stream balance notice!
  const comReq = with11.requirements.find(
    (r) => r.sectionId === 'sec_11_com' && r.streamSyncGroupId === 'ssync_11_4',
  );
  assert.ok(comReq);
  const unequal = {
    ...with11,
    requirements: with11.requirements.filter((r) => r.id !== comReq.id),
  };
  const notices = getStreamBalanceNotices(unequal);
  assert.equal(notices.length, 1);
  assert.ok(notices[0].message.includes('Commerce'));
  assert.ok(notices[0].message.includes('Free'));
  console.log('PASS [TS] class_11_default_streams_sync_and_unequal_notice');
}

// Test 5: Plain-language diagnostics group identical problems across classes,
// never show internal codes or technical jargon, and separate Must fix from Warnings.
{
  const input = createStarterTimetable('CBSE');
  const sb = input.teachers.find((t) => t.shortCode === 'SB') || input.teachers[0];
  const grouped = buildFriendlyDiagnostics({
    input,
    lastSolve: {
      status: 'PARTIAL',
      rawSolverStatus: 'FEASIBLE',
      timedOut: false,
      placements: [],
      freeSlots: [
        {
          shiftId: 'shift_morning',
          sectionId: 'sec_9a',
          sectionName: '9-A',
          periodNumber: 8,
          freeDays: ['MON', 'TUE'],
        },
      ],
      subjectSummaries: [],
      gradeParityDiscrepancies: [],
      precheckBottlenecks: [
        {
          code: 'TEACHER_WEEKLY_OVERLOAD',
          severity: 'HARD',
          message: `${input.teachers[0].name} is assigned 38 periods a week, but their limit is 32.`,
          entityIds: [input.teachers[0].id],
        },
      ],
      unplacedItems: [
        {
          demandId: 'u1',
          kind: 'REQUIREMENT',
          label: '6-A - Regional Language',
          blockSize: 1,
          blocksUnplaced: 1,
          daysPerWeek: 6,
          sectionIds: ['6-A'],
          teacherIds: [sb.id],
          resourceIds: [],
          possibleReasons: [
            `Teacher ${sb.shortCode} is not free on Saturday. Make ${sb.shortCode} free on Saturday or choose another teacher.`,
          ],
        },
        {
          demandId: 'u2',
          kind: 'REQUIREMENT',
          label: '7-A - Regional Language',
          blockSize: 1,
          blocksUnplaced: 1,
          daysPerWeek: 6,
          sectionIds: ['7-A'],
          teacherIds: [sb.id],
          resourceIds: [],
          possibleReasons: [
            `Teacher ${sb.shortCode} is not free on Saturday. Make ${sb.shortCode} free on Saturday or choose another teacher.`,
          ],
        },
        {
          demandId: 'u3',
          kind: 'REQUIREMENT',
          label: '8-A - Regional Language',
          blockSize: 1,
          blocksUnplaced: 1,
          daysPerWeek: 6,
          sectionIds: ['8-A'],
          teacherIds: [sb.id],
          resourceIds: [],
          possibleReasons: [
            `Teacher ${sb.shortCode} is not free on Saturday. Make ${sb.shortCode} free on Saturday or choose another teacher.`,
          ],
        },
        {
          demandId: 'u4',
          kind: 'REQUIREMENT',
          label: '9-A - Regional Language',
          blockSize: 1,
          blocksUnplaced: 1,
          daysPerWeek: 6,
          sectionIds: ['9-A'],
          teacherIds: [sb.id],
          resourceIds: [],
          possibleReasons: [
            `Teacher ${sb.shortCode} is not free on Saturday. Make ${sb.shortCode} free on Saturday or choose another teacher.`,
          ],
        },
      ],
      warnings: [],
      hardViolations: [],
      metrics: {
        solveTimeMs: 500,
        workersUsed: 2,
        cpuCount: 4,
        totalBlocksRequested: 10,
        totalBlocksPlaced: 6,
        totalBlocksUnplaced: 4,
        placementRatePct: 60,
        freeSlotDayCount: 2,
        softPenalty: 0,
        numVariables: 100,
        numConstraints: 100,
      },
    },
    liveHardViolations: [],
    liveSoftWarnings: [],
    liveFreeSlots: [
      {
        shiftId: 'shift_morning',
        sectionId: 'sec_9a',
        sectionName: '9-A',
        periodNumber: 8,
        freeDays: ['MON', 'TUE'],
      },
    ],
  });

  // 4 identical unplaced items MUST collapse into 1 grouped card (+ 1 overload card = 2 Must Fix total)
  assert.equal(grouped.mustFixCount, 2);
  assert.equal(grouped.warningCount, 1);

  const missingCard = grouped.mustFix
    .flatMap((g) => g.items)
    .find((i) => i.message.includes('Regional Language'));
  assert.ok(missingCard, 'Expected grouped Regional Language card');
  assert.equal(
    missingCard.message,
    `Regional Language is missing for Class 6-A, 7-A, 8-A and 9-A. Teacher ${sb.shortCode} is not free on Saturday. Make ${sb.shortCode} free on Saturday or choose another teacher.`,
  );
  assert.equal(missingCard.action?.targetStep, 2);
  assert.equal(missingCard.action?.teacherId, sb.id);

  // Verify zero banned technical words or uppercase error codes across all cards
  const allMessages = [
    ...grouped.mustFix.flatMap((g) => g.items.map((i) => i.message)),
    ...grouped.warnings.flatMap((g) => g.items.map((i) => i.message)),
  ].join(' ');
  for (const banned of ['blockSize', 'pinToSaturday', 'valid daily', 'slot', 'TEACHER_WEEKLY_OVERLOAD']) {
    assert.ok(!allMessages.toLowerCase().includes(banned.toLowerCase()), `Found banned term: ${banned}`);
  }
  console.log('PASS [TS] plain_language_grouped_cards_and_no_jargon');
}

console.log('\nAll 5/5 section auto-creation, stream sync, and plain-language diagnostic tests passed.');
