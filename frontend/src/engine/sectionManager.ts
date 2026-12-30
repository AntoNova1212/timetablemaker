import type {
  CurriculumRequirement,
  ElectiveGroup,
  Section,
  Subject,
  Teacher,
  TimetableInput,
} from '../types/timetable';
import { ALL_GRADES_CATALOG, estimateActualWeeklyRange } from '../presets/boardPresets.ts';

/**
 * Senior-secondary subjects added automatically when Class 11 or 12 is selected.
 */
export const SENIOR_STREAM_SUBJECTS: Subject[] = [
  { id: 'sub_phy', name: 'Physics', shortCode: 'PHY', color: '#bbf7d0', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_chem', name: 'Chemistry', shortCode: 'CHM', color: '#a7f3d0', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_bio', name: 'Biology', shortCode: 'BIO', color: '#d9f99d', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_acc', name: 'Accountancy', shortCode: 'ACC', color: '#fde68a', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_bst', name: 'Business Studies', shortCode: 'BST', color: '#fcd34d', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_eco', name: 'Economics', shortCode: 'ECO', color: '#fed7aa', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_psy', name: 'Psychology', shortCode: 'PSY', color: '#ddd6fe', category: 'ELECTIVE', defaultBlockSize: 1 },
  { id: 'sub_app_math', name: 'Applied Mathematics', shortCode: 'AMAT', color: '#c7d2fe', category: 'ELECTIVE', defaultBlockSize: 1 },
];

export interface StreamPresetDef {
  key: string;
  streamName: string;
  suffix: string;
  /** Ordered synchronized stream slots (slot 0 -> ssync_{grade}_1, etc.) */
  slotSubjectIds: string[];
}

export const DEFAULT_SENIOR_STREAMS: StreamPresetDef[] = [
  {
    key: 'pcm',
    streamName: 'Science (PCM)',
    suffix: 'PCM',
    slotSubjectIds: ['sub_phy', 'sub_chem', 'sub_math', 'sub_comp'],
  },
  {
    key: 'pcb',
    streamName: 'Science (PCB)',
    suffix: 'PCB',
    slotSubjectIds: ['sub_phy', 'sub_chem', 'sub_bio', 'sub_psy'],
  },
  {
    key: 'com',
    streamName: 'Commerce',
    suffix: 'COM',
    slotSubjectIds: ['sub_acc', 'sub_bst', 'sub_eco', 'sub_app_math'],
  },
];

function findEligibleTeacher(
  teachers: Teacher[],
  subjectId: string,
  grade: string,
  shiftId: string,
): string | null {
  const match = teachers.find((t) => {
    const subjOk = t.subjectIds.length === 0 || t.subjectIds.includes(subjectId);
    const gradeOk =
      !t.eligibleGrades || t.eligibleGrades.length === 0 || t.eligibleGrades.includes(grade);
    const shiftOk = t.allowedShiftIds.length === 0 || t.allowedShiftIds.includes(shiftId);
    return subjOk && gradeOk && shiftOk;
  });
  return match?.id ?? null;
}

function makeUid(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Ensures required subjects (e.g. Physics, Accountancy) exist in `input.subjects`.
 */
function ensureSubjectsExist(existing: Subject[], neededIds: string[]): Subject[] {
  const byId = new Set(existing.map((s) => s.id));
  const next = [...existing];
  for (const id of neededIds) {
    if (byId.has(id)) continue;
    const preset = SENIOR_STREAM_SUBJECTS.find((s) => s.id === id);
    if (preset) {
      next.push({ ...preset });
      byId.add(id);
    }
  }
  return next;
}

/**
 * Builds default board-appropriate requirements for a standard Class 1-10 section.
 */
export function buildDefaultRequirementsForSection(
  input: TimetableInput,
  section: Section,
): CurriculumRequirement[] {
  const shift = input.shifts.find((s) => s.id === section.shiftId) ?? input.shifts[0];
  const hasHalfSat =
    Boolean(shift) &&
    input.workingDays.includes('SAT') &&
    shift.saturdayPeriods > 0 &&
    shift.saturdayPeriods < shift.weekdayPeriods;

  const subById = Object.fromEntries(input.subjects.map((s) => [s.id, s]));
  const reqs: CurriculumRequirement[] = [];

  const pushReq = (
    subjectId: string,
    opts?: Partial<Pick<CurriculumRequirement, 'periodsPerDay' | 'blockSize' | 'daysPerWeek' | 'pinToSaturday'>>,
  ) => {
    const subj = subById[subjectId];
    if (!subj) return;
    const blockSize = opts?.blockSize ?? 1;
    const periodsPerDay = opts?.periodsPerDay ?? blockSize;
    reqs.push({
      id: makeUid('req'),
      sectionId: section.id,
      subjectId,
      periodsPerDay,
      blockSize,
      daysPerWeek: opts?.daysPerWeek ?? null,
      fixedDays: null,
      pinToSaturday: opts?.pinToSaturday ?? false,
      teacherId: findEligibleTeacher(input.teachers, subjectId, section.grade, section.shiftId),
      resourceId: subj.requiredResourceId ?? null,
    });
  };

  // Pick board-appropriate core subjects
  if (input.boardPreset === 'ICSE') {
    ['sub_eng', 'sub_math', 'sub_phy', 'sub_chem', 'sub_his', 'sub_hin'].forEach((sid) => {
      if (subById[sid]) pushReq(sid, { pinToSaturday: sid === 'sub_math' && hasHalfSat });
    });
  } else if (input.boardPreset === 'STATE') {
    ['sub_eng', 'sub_lang1', 'sub_math', 'sub_sci', 'sub_sst', 'sub_hin'].forEach((sid) => {
      if (subById[sid]) pushReq(sid, { pinToSaturday: sid === 'sub_math' && hasHalfSat });
    });
  } else {
    // CBSE default core
    ['sub_eng', 'sub_math', 'sub_sci', 'sub_sst', 'sub_hin'].forEach((sid) => {
      if (subById[sid]) pushReq(sid, { pinToSaturday: sid === 'sub_math' && hasHalfSat });
    });
  }

  // Split PE + Art row
  if (subById['sub_pe']) {
    pushReq('sub_pe', {
      daysPerWeek: hasHalfSat ? 3 : 2,
      pinToSaturday: hasHalfSat,
    });
  }
  if (subById['sub_art']) {
    pushReq('sub_art', { daysPerWeek: 3 });
  }

  // Labs: double-period labs for Grades 9-10, single-period labs/comp for lower grades
  const isSeniorMiddle = section.grade === '9' || section.grade === '10';
  if (isSeniorMiddle && subById['sub_sci_lab']) {
    pushReq('sub_sci_lab', { periodsPerDay: 2, blockSize: 2, daysPerWeek: 2 });
    if (subById['sub_comp_lab']) {
      pushReq('sub_comp_lab', { periodsPerDay: 2, blockSize: 2, daysPerWeek: 3 });
    }
  } else {
    if (subById['sub_comp']) pushReq('sub_comp');
    if (subById['sub_sci_lab']) pushReq('sub_sci_lab', { daysPerWeek: 2 });
    if (subById['sub_comp_lab']) pushReq('sub_comp_lab', { daysPerWeek: 3 });
  }

  return reqs;
}

/**
 * Selects a grade and auto-creates:
 * - For Classes 1-10: Section A (`{grade}-A`) with board default subjects.
 * - For Classes 11-12: Science (PCM), Science (PCB), and Commerce streams
 *   with synchronized stream blocks + combined Common English & PE groups.
 */
export function selectGradeWithAutoSections(
  input: TimetableInput,
  grade: string,
  targetShiftId?: string,
): TimetableInput {
  const existingGrades =
    input.gradesOffered && input.gradesOffered.length > 0
      ? input.gradesOffered
      : Array.from(new Set(input.sections.map((s) => s.grade)));

  const nextGrades = existingGrades.includes(grade)
    ? existingGrades
    : ALL_GRADES_CATALOG.filter((g) => g === grade || existingGrades.includes(g));

  // If sections for this grade already exist, just ensure grade is marked offered
  if (input.sections.some((s) => s.grade === grade)) {
    return { ...input, gradesOffered: nextGrades };
  }

  const shiftId = targetShiftId || input.shifts[0]?.id || 'shift_morning';
  const shift = input.shifts.find((s) => s.id === shiftId) ?? input.shifts[0];
  const hasHalfSat =
    Boolean(shift) &&
    input.workingDays.includes('SAT') &&
    shift.saturdayPeriods > 0 &&
    shift.saturdayPeriods < shift.weekdayPeriods;

  // Classes 11 & 12: auto-create default Streams (Science PCM, Science PCB, Commerce)
  if (grade === '11' || grade === '12') {
    const neededSubjs = Array.from(
      new Set([
        ...DEFAULT_SENIOR_STREAMS.flatMap((st) => st.slotSubjectIds),
        'sub_eng',
        'sub_pe',
      ]),
    );
    const subjects = ensureSubjectsExist(input.subjects, neededSubjs);
    const subById = Object.fromEntries(subjects.map((s) => [s.id, s]));
    const streamGroupId = `stream_grp_${grade}`;

    const newSections: Section[] = DEFAULT_SENIOR_STREAMS.map((st) => ({
      id: `sec_${grade}_${st.key}`,
      shiftId,
      grade,
      name: `${grade}-${st.suffix}`,
      streamName: st.streamName,
      streamGroupId,
      classTeacherId: null,
      classTeacherPeriod: 1,
    }));

    const newReqs: CurriculumRequirement[] = [];
    DEFAULT_SENIOR_STREAMS.forEach((st, stIdx) => {
      const sec = newSections[stIdx];
      st.slotSubjectIds.forEach((subjId, slotIdx) => {
        const subj = subById[subjId];
        if (!subj) return;
        newReqs.push({
          id: makeUid(`req_${grade}_${st.key}_s${slotIdx + 1}`),
          sectionId: sec.id,
          subjectId: subjId,
          periodsPerDay: 1,
          blockSize: 1,
          daysPerWeek: null,
          fixedDays: null,
          pinToSaturday: slotIdx === 0 && hasHalfSat,
          streamSyncGroupId: `ssync_${grade}_${slotIdx + 1}`,
          teacherId: findEligibleTeacher(input.teachers, subjId, grade, shiftId),
          resourceId: subj.requiredResourceId ?? null,
        });
      });
    });

    // Common subjects across all streams in this grade (1 teacher + 1 room takes combined group)
    const commonSectionIds = newSections.map((s) => s.id);
    const newElectives: ElectiveGroup[] = [];
    if (subById['sub_eng']) {
      newElectives.push({
        id: `common_${grade}_eng`,
        name: `Class ${grade} Common English (All Streams)`,
        shiftId,
        groupKind: 'COMMON_STREAM',
        sectionIds: commonSectionIds,
        periodsPerDay: 1,
        blockSize: 1,
        daysPerWeek: null,
        fixedDays: null,
        pinToSaturday: hasHalfSat,
        options: [
          {
            subjectId: 'sub_eng',
            teacherId: findEligibleTeacher(input.teachers, 'sub_eng', grade, shiftId) || '',
            resourceId: null,
          },
        ],
      });
    }
    if (subById['sub_pe']) {
      newElectives.push({
        id: `common_${grade}_pe`,
        name: `Class ${grade} Common Physical Education`,
        shiftId,
        groupKind: 'COMMON_STREAM',
        sectionIds: commonSectionIds,
        periodsPerDay: 1,
        blockSize: 1,
        daysPerWeek: hasHalfSat ? 3 : 2,
        fixedDays: null,
        pinToSaturday: false,
        options: [
          {
            subjectId: 'sub_pe',
            teacherId: findEligibleTeacher(input.teachers, 'sub_pe', grade, shiftId) || '',
            resourceId: subById['sub_pe'].requiredResourceId ?? null,
          },
        ],
      });
    }

    return {
      ...input,
      gradesOffered: nextGrades,
      subjects,
      sections: [...input.sections, ...newSections],
      requirements: [...input.requirements, ...newReqs],
      electiveGroups: [...input.electiveGroups, ...newElectives],
    };
  }

  // Classes 1-10: auto-create Section A with board default subjects
  const newSec: Section = {
    id: `sec_${grade}a_${Date.now().toString(36)}`,
    shiftId,
    grade,
    name: `${grade}-A`,
    classTeacherId: null,
    classTeacherPeriod: 1,
  };
  const newReqs = buildDefaultRequirementsForSection(input, newSec);

  return {
    ...input,
    gradesOffered: nextGrades,
    sections: [...input.sections, newSec],
    requirements: [...input.requirements, ...newReqs],
  };
}

/**
 * Checks whether deselecting a grade would discard edited or user-configured data,
 * so Step 1 can ask for confirmation before removing it.
 */
export function hasGradeEditedData(
  input: TimetableInput,
  grade: string,
): { hasEdits: boolean; sectionCount: number; summary: string } {
  const secs = input.sections.filter((s) => s.grade === grade);
  if (secs.length === 0) {
    return { hasEdits: false, sectionCount: 0, summary: '' };
  }
  const secIds = new Set(secs.map((s) => s.id));
  const reqs = input.requirements.filter((r) => secIds.has(r.sectionId));
  const groups = input.electiveGroups.filter((g) => g.sectionIds.some((id) => secIds.has(id)));

  const hasMultipleStandard = grade !== '11' && grade !== '12' && secs.length > 1;
  const hasClassTeacher = secs.some((s) => Boolean(s.classTeacherId));
  const hasAssignedTeachers = reqs.some((r) => Boolean(r.teacherId));
  const hasLocks = input.lockedPlacements.some((p) => p.sectionIds.some((id) => secIds.has(id)));

  // Compare against pristine auto-created subject list for a standard single section
  let hasModifiedCurriculum = false;
  if (grade !== '11' && grade !== '12' && secs.length === 1) {
    const baseline = buildDefaultRequirementsForSection(input, secs[0]);
    const baseSig = baseline.map((r) => `${r.subjectId}:${r.periodsPerDay}:${r.blockSize}:${r.daysPerWeek ?? 'F'}`).sort().join('|');
    const curSig = reqs.map((r) => `${r.subjectId}:${r.periodsPerDay}:${r.blockSize}:${r.daysPerWeek ?? 'F'}`).sort().join('|');
    if (baseSig !== curSig) hasModifiedCurriculum = true;
  } else if (grade === '11' || grade === '12') {
    if (secs.length !== DEFAULT_SENIOR_STREAMS.length) hasModifiedCurriculum = true;
  }

  const hasEdits =
    hasMultipleStandard ||
    hasClassTeacher ||
    hasAssignedTeachers ||
    hasModifiedCurriculum ||
    hasLocks ||
    (grade !== '11' && grade !== '12' && groups.length > 0);

  const parts: string[] = [`${secs.length} section(s)`];
  if (reqs.length > 0) parts.push(`${reqs.length} subject assignment(s)`);
  if (hasClassTeacher) parts.push('Class Teacher assignments');
  if (groups.length > 0) parts.push(`${groups.length} elective/common group(s)`);

  return {
    hasEdits,
    sectionCount: secs.length,
    summary: parts.join(', '),
  };
}

/**
 * Removes a grade and all its sections, requirements, elective/common groups, and locks.
 */
export function removeGradeAndItsData(input: TimetableInput, grade: string): TimetableInput {
  const existingGrades =
    input.gradesOffered && input.gradesOffered.length > 0
      ? input.gradesOffered
      : Array.from(new Set(input.sections.map((s) => s.grade)));
  const nextGrades = existingGrades.filter((g) => g !== grade);
  const removedSecIds = new Set(input.sections.filter((s) => s.grade === grade).map((s) => s.id));

  return {
    ...input,
    gradesOffered: nextGrades,
    sections: input.sections.filter((s) => s.grade !== grade),
    requirements: input.requirements.filter((r) => !removedSecIds.has(r.sectionId)),
    electiveGroups: input.electiveGroups
      .map((g) => ({ ...g, sectionIds: g.sectionIds.filter((id) => !removedSecIds.has(id)) }))
      .filter((g) => g.sectionIds.length > 0),
    lockedPlacements: input.lockedPlacements.filter(
      (p) => !p.sectionIds.some((id) => removedSecIds.has(id)),
    ),
  };
}

/**
 * Adds the next section letter (B, C, D...) for a grade, copying the existing
 * section's subjects, daily periods, block sizes, split settings, and Saturday pins.
 */
export function addNextSectionForGrade(
  input: TimetableInput,
  grade: string,
  shiftIdOverride?: string,
): { nextInput: TimetableInput; createdSection: Section } {
  const sameGrade = input.sections.filter((s) => s.grade === grade && !s.streamGroupId);
  const usedLetters = new Set(
    sameGrade.map((s) => {
      const parts = s.name.split('-');
      return (parts[parts.length - 1] || '').toUpperCase();
    }),
  );

  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let nextLetter = 'A';
  for (const ch of alphabet) {
    if (!usedLetters.has(ch)) {
      nextLetter = ch;
      break;
    }
  }

  const templateSec = sameGrade[0];
  const shiftId = shiftIdOverride || templateSec?.shiftId || input.shifts[0]?.id || 'shift_morning';
  const createdSection: Section = {
    id: `sec_${grade}${nextLetter.toLowerCase()}_${Date.now().toString(36)}`,
    shiftId,
    grade,
    name: `${grade}-${nextLetter}`,
    classTeacherId: null,
    classTeacherPeriod: 1,
  };

  let copiedReqs: CurriculumRequirement[];
  if (templateSec) {
    const templateReqs = input.requirements.filter((r) => r.sectionId === templateSec.id);
    copiedReqs = templateReqs.map((r) => ({
      ...r,
      id: makeUid('req'),
      sectionId: createdSection.id,
      // Keep an eligible teacher if template teacher is eligible, or auto-pick one
      teacherId:
        r.teacherId ??
        findEligibleTeacher(input.teachers, r.subjectId, grade, shiftId),
    }));
  } else {
    copiedReqs = buildDefaultRequirementsForSection(input, createdSection);
  }

  return {
    createdSection,
    nextInput: {
      ...input,
      sections: [...input.sections, createdSection],
      requirements: [...input.requirements, ...copiedReqs],
    },
  };
}

/**
 * Adds a custom stream (e.g. Humanities / Arts) to Class 11 or 12,
 * joining sibling common-subject groups and synchronized stream blocks.
 */
export function addCustomStreamForGrade(
  input: TimetableInput,
  grade: string,
  streamName: string,
  suffixRaw?: string,
): { nextInput: TimetableInput; createdSection: Section } {
  const cleanName = streamName.trim() || 'Humanities';
  const suffix = (suffixRaw?.trim() || cleanName.slice(0, 3)).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const streamGroupId = `stream_grp_${grade}`;
  const siblingStreams = input.sections.filter((s) => s.streamGroupId === streamGroupId);
  const shiftId = siblingStreams[0]?.shiftId || input.shifts[0]?.id || 'shift_morning';

  const createdSection: Section = {
    id: `sec_${grade}_${suffix.toLowerCase()}_${Date.now().toString(36)}`,
    shiftId,
    grade,
    name: `${grade}-${suffix}`,
    streamName: cleanName,
    streamGroupId,
    classTeacherId: null,
    classTeacherPeriod: 1,
  };

  // Join existing COMMON_STREAM groups for this grade
  const updatedElectives = input.electiveGroups.map((g) => {
    if (
      g.groupKind === 'COMMON_STREAM' &&
      siblingStreams.some((s) => g.sectionIds.includes(s.id)) &&
      !g.sectionIds.includes(createdSection.id)
    ) {
      return { ...g, sectionIds: [...g.sectionIds, createdSection.id] };
    }
    return g;
  });

  // Ensure Psychology / Economics exist as sensible starter subjects for the new stream
  const subjects = ensureSubjectsExist(input.subjects, ['sub_eco', 'sub_psy']);
  const starterSubjs = ['sub_eco', 'sub_psy'].filter((id) => subjects.some((s) => s.id === id));
  const newReqs: CurriculumRequirement[] = starterSubjs.map((subjId, idx) => ({
    id: makeUid(`req_${grade}_${suffix}`),
    sectionId: createdSection.id,
    subjectId: subjId,
    periodsPerDay: 1,
    blockSize: 1,
    daysPerWeek: null,
    fixedDays: null,
    pinToSaturday: false,
    streamSyncGroupId: `ssync_${grade}_${idx + 1}`,
    teacherId: findEligibleTeacher(input.teachers, subjId, grade, shiftId),
    resourceId: null,
  }));

  return {
    createdSection,
    nextInput: {
      ...input,
      subjects,
      sections: [...input.sections, createdSection],
      requirements: [...input.requirements, ...newReqs],
      electiveGroups: updatedElectives,
    },
  };
}

/**
 * Checks every Class 11/12 stream group for unequal subject counts so the UI
 * can tell the user before generating which stream will have Free slots.
 */
export interface StreamBalanceNotice {
  grade: string;
  streamGroupId: string;
  lighterSectionIds: string[];
  message: string;
}

export function getStreamBalanceNotices(input: TimetableInput): StreamBalanceNotice[] {
  const byGroup = new Map<string, Section[]>();
  for (const sec of input.sections) {
    if (!sec.streamGroupId) continue;
    const arr = byGroup.get(sec.streamGroupId) ?? [];
    arr.push(sec);
    byGroup.set(sec.streamGroupId, arr);
  }

  const shiftById = Object.fromEntries(input.shifts.map((s) => [s.id, s]));
  const notices: StreamBalanceNotice[] = [];

  for (const [grpId, secs] of byGroup.entries()) {
    if (secs.length < 2) continue;
    const totals = new Map<string, { periodDays: number; subjectCount: number }>();
    for (const s of secs) {
      const sh = shiftById[s.shiftId];
      const reqs = input.requirements.filter((r) => r.sectionId === s.id);
      const common = input.electiveGroups.filter((g) => g.sectionIds.includes(s.id));
      let pd = 0;
      for (const r of reqs) pd += estimateActualWeeklyRange(r, sh, input.workingDays).max;
      for (const g of common) pd += estimateActualWeeklyRange(g, sh, input.workingDays).max;
      totals.set(s.id, { periodDays: pd, subjectCount: reqs.length + common.length });
    }

    const maxPd = Math.max(...Array.from(totals.values()).map((v) => v.periodDays));
    const minPd = Math.min(...Array.from(totals.values()).map((v) => v.periodDays));
    if (maxPd > minPd) {
      const lighter = secs.filter((s) => (totals.get(s.id)?.periodDays ?? 0) < maxPd);
      const heavier = secs.filter((s) => (totals.get(s.id)?.periodDays ?? 0) === maxPd);
      const lightNames = lighter.map((s) => s.streamName || s.name).join(', ');
      const heavyNames = heavier.map((s) => s.streamName || s.name).join(', ');
      const diffPd = maxPd - minPd;
      notices.push({
        grade: secs[0].grade,
        streamGroupId: grpId,
        lighterSectionIds: lighter.map((s) => s.id),
        message: `Class ${secs[0].grade} streams have different subject totals: ${lightNames} has ${diffPd} fewer periods a week than ${heavyNames}. Extra synchronized slots will show as Free unless you add an optional subject.`,
      });
    }
  }

  return notices;
}
