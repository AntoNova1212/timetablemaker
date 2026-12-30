import type {
  BoardPreset,
  CurriculumRequirement,
  DayOfWeek,
  Resource,
  Section,
  Shift,
  ShiftSlot,
  Subject,
  Teacher,
  TimetableInput,
} from '../types/timetable';
import { DAY_ORDER, getShiftActivePeriods } from '../engine/validator.ts';

export interface BoardPresetMeta {
  id: BoardPreset;
  name: string;
  tagline: string;
  defaultGrades: string[];
  defaultWeekdayPeriods: number;
  defaultSaturdayPeriods: number;
  defaultPeriodMinutes: number;
  defaultLunchAfterPeriod: number;
  defaultLunchMinutes: number;
  defaultAssemblyMinutes: number;
  defaultWorkingDays: DayOfWeek[];
  defaultStartMin: number;
  defaultSubjects: Subject[];
}

export const ALL_GRADES_CATALOG = [
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  '11',
  '12',
];

export const DAY_LABELS: Record<DayOfWeek, string> = {
  MON: 'Mon',
  TUE: 'Tue',
  WED: 'Wed',
  THU: 'Thu',
  FRI: 'Fri',
  SAT: 'Sat',
};

export function formatMinutes(m: number): string {
  const h = Math.floor(m / 60);
  const mn = m % 60;
  return `${String(h).padStart(2, '0')}:${String(mn).padStart(2, '0')}`;
}

export function parseTimeToMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  const h = Math.max(0, Math.min(23, Number(hStr) || 0));
  const m = Math.max(0, Math.min(59, Number(mStr) || 0));
  return h * 60 + m;
}

export function formatDayList(days: DayOfWeek[]): string {
  const ordered = [...new Set(days)].sort((a, b) => (DAY_ORDER[a] ?? 99) - (DAY_ORDER[b] ?? 99));
  if (ordered.length === 0) return '';
  if (ordered.length === 1) return DAY_LABELS[ordered[0]];
  const idxs = ordered.map((d) => DAY_ORDER[d]);
  const contiguous = idxs.every((val, i) => i === 0 || val === idxs[i - 1] + 1);
  if (contiguous && ordered.length >= 2) {
    return `${DAY_LABELS[ordered[0]]}–${DAY_LABELS[ordered[ordered.length - 1]]}`;
  }
  return ordered.map((d) => DAY_LABELS[d]).join('/');
}

/**
 * Estimates actual weekly periods for a requirement BEFORE solving, accounting
 * for half-day Saturday skips and pinToSaturday.
 */
export function estimateActualWeeklyRange(
  req: Pick<CurriculumRequirement, 'periodsPerDay' | 'daysPerWeek' | 'fixedDays' | 'pinToSaturday'>,
  shift: Shift | undefined,
  workingDays: DayOfWeek[],
): { min: number; max: number; label: string } {
  const satP = shift ? getShiftActivePeriods(shift, 'SAT', workingDays) : 0;
  const wkP = shift ? shift.weekdayPeriods : 8;
  const hasHalfSat = workingDays.includes('SAT') && satP > 0 && satP < wkP;

  if (req.fixedDays && req.fixedDays.length > 0) {
    const active = req.fixedDays.filter((d) => workingDays.includes(d));
    const hi = active.length * req.periodsPerDay;
    const lo =
      hasHalfSat && active.includes('SAT') && !req.pinToSaturday
        ? Math.max(0, active.length - 1) * req.periodsPerDay
        : hi;
    return { min: lo, max: hi, label: lo === hi ? `${hi}/wk` : `${lo}–${hi}/wk` };
  }

  if (req.daysPerWeek && req.daysPerWeek < workingDays.length) {
    const exact = req.daysPerWeek * req.periodsPerDay;
    return { min: exact, max: exact, label: `${exact}/wk` };
  }

  // Full week
  const full = workingDays.length * req.periodsPerDay;
  if (hasHalfSat && !req.pinToSaturday) {
    const lo = Math.max(1, workingDays.length - 1) * req.periodsPerDay;
    return { min: lo, max: full, label: `${lo}–${full}/wk` };
  }
  return { min: full, max: full, label: `${full}/wk` };
}

export function buildShiftSlots(params: {
  startMin: number;
  numPeriods: number;
  periodDuration: number;
  lunchAfterPeriod: number;
  lunchDuration: number;
  assemblyDuration: number;
  assemblyLabel?: string;
}): { slots: ShiftSlot[]; endMin: number } {
  const slots: ShiftSlot[] = [];
  let cur = params.startMin;
  let idx = 0;

  if (params.assemblyDuration > 0) {
    slots.push({
      index: idx++,
      kind: 'ASSEMBLY',
      label: params.assemblyLabel || 'Morning Assembly',
      startMin: cur,
      endMin: cur + params.assemblyDuration,
    });
    cur += params.assemblyDuration;
  }

  for (let p = 1; p <= params.numPeriods; p++) {
    slots.push({
      index: idx++,
      periodNumber: p,
      kind: 'PERIOD',
      label: `Period ${p}`,
      startMin: cur,
      endMin: cur + params.periodDuration,
    });
    cur += params.periodDuration;

    if (p === params.lunchAfterPeriod && params.lunchDuration > 0) {
      slots.push({
        index: idx++,
        kind: 'LUNCH',
        label: 'Lunch Break',
        startMin: cur,
        endMin: cur + params.lunchDuration,
      });
      cur += params.lunchDuration;
    }
  }

  return { slots, endMin: cur };
}

const DEFAULT_RESOURCES: Resource[] = [
  { id: 'res_sci_lab', name: 'Composite Science Lab', type: 'LAB', capacity: 2 },
  { id: 'res_comp_lab', name: 'Computer Lab', type: 'LAB', capacity: 2 },
  { id: 'res_playground', name: 'Sports Ground', type: 'PLAYGROUND', capacity: 3 },
  { id: 'res_art_room', name: 'Art & Music Studio', type: 'HALL', capacity: 2 },
];

const CBSE_SUBJECTS: Subject[] = [
  { id: 'sub_eng', name: 'English', shortCode: 'ENG', color: '#bfdbfe', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_math', name: 'Mathematics', shortCode: 'MAT', color: '#c7d2fe', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_sci', name: 'Science', shortCode: 'SCI', color: '#bbf7d0', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_sst', name: 'Social Science', shortCode: 'SST', color: '#fde68a', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_hin', name: 'Hindi', shortCode: 'HIN', color: '#fbcfe8', category: 'LANGUAGE', defaultBlockSize: 1 },
  { id: 'sub_san', name: 'Sanskrit', shortCode: 'SAN', color: '#ddd6fe', category: 'LANGUAGE', defaultBlockSize: 1 },
  { id: 'sub_comp', name: 'Computer Science', shortCode: 'CMP', color: '#a5f3fc', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_sci_lab', name: 'Science Practical', shortCode: 'SLAB', color: '#86efac', category: 'LAB', defaultBlockSize: 2, requiredResourceId: 'res_sci_lab' },
  { id: 'sub_comp_lab', name: 'Computer Lab', shortCode: 'CLAB', color: '#99f6e4', category: 'LAB', defaultBlockSize: 2, requiredResourceId: 'res_comp_lab' },
  { id: 'sub_pe', name: 'Physical Education', shortCode: 'PE', color: '#fed7aa', category: 'ACTIVITY', defaultBlockSize: 1, requiredResourceId: 'res_playground' },
  { id: 'sub_art', name: 'Art & Music', shortCode: 'ART', color: '#fecaca', category: 'ACTIVITY', defaultBlockSize: 1, requiredResourceId: 'res_art_room' },
];

const ICSE_SUBJECTS: Subject[] = [
  { id: 'sub_eng', name: 'English Lang & Lit', shortCode: 'ENG', color: '#bfdbfe', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_math', name: 'Mathematics', shortCode: 'MAT', color: '#c7d2fe', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_phy', name: 'Physics', shortCode: 'PHY', color: '#bbf7d0', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_chem', name: 'Chemistry', shortCode: 'CHM', color: '#a7f3d0', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_bio', name: 'Biology', shortCode: 'BIO', color: '#d9f99d', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_his', name: 'History & Civics', shortCode: 'HIS', color: '#fde68a', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_geo', name: 'Geography', shortCode: 'GEO', color: '#fcd34d', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_hin', name: 'Second Language (Hindi)', shortCode: 'HIN', color: '#fbcfe8', category: 'LANGUAGE', defaultBlockSize: 1 },
  { id: 'sub_comp', name: 'Computer Applications', shortCode: 'CMP', color: '#a5f3fc', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_sci_lab', name: 'Science Practical', shortCode: 'SLAB', color: '#86efac', category: 'LAB', defaultBlockSize: 2, requiredResourceId: 'res_sci_lab' },
  { id: 'sub_pe', name: 'SUPW / Sports', shortCode: 'PE', color: '#fed7aa', category: 'ACTIVITY', defaultBlockSize: 1, requiredResourceId: 'res_playground' },
  { id: 'sub_art', name: 'Art & Music', shortCode: 'ART', color: '#fecaca', category: 'ACTIVITY', defaultBlockSize: 1, requiredResourceId: 'res_art_room' },
];

const STATE_SUBJECTS: Subject[] = [
  { id: 'sub_eng', name: 'English', shortCode: 'ENG', color: '#bfdbfe', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_lang1', name: 'Regional Language', shortCode: 'RL1', color: '#fbcfe8', category: 'LANGUAGE', defaultBlockSize: 1 },
  { id: 'sub_hin', name: 'Hindi', shortCode: 'HIN', color: '#ddd6fe', category: 'LANGUAGE', defaultBlockSize: 1 },
  { id: 'sub_math', name: 'Mathematics', shortCode: 'MAT', color: '#c7d2fe', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_sci', name: 'General Science', shortCode: 'SCI', color: '#bbf7d0', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_sst', name: 'Social Studies', shortCode: 'SST', color: '#fde68a', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_comp', name: 'ICT / Computer', shortCode: 'ICT', color: '#a5f3fc', category: 'CORE', defaultBlockSize: 1 },
  { id: 'sub_sci_lab', name: 'Science Lab', shortCode: 'SLAB', color: '#86efac', category: 'LAB', defaultBlockSize: 2, requiredResourceId: 'res_sci_lab' },
  { id: 'sub_pe', name: 'Physical Training', shortCode: 'PT', color: '#fed7aa', category: 'ACTIVITY', defaultBlockSize: 1, requiredResourceId: 'res_playground' },
  { id: 'sub_art', name: 'Work Experience / Art', shortCode: 'ART', color: '#fecaca', category: 'ACTIVITY', defaultBlockSize: 1, requiredResourceId: 'res_art_room' },
];

export const BOARD_PRESETS: Record<BoardPreset, BoardPresetMeta> = {
  CBSE: {
    id: 'CBSE',
    name: 'CBSE',
    tagline: '8 weekday periods (40 min) + Half-day Saturday (4 periods), double-period senior labs.',
    defaultGrades: ['6', '7', '8', '9', '10'],
    defaultWeekdayPeriods: 8,
    defaultSaturdayPeriods: 4,
    defaultPeriodMinutes: 40,
    defaultLunchAfterPeriod: 4,
    defaultLunchMinutes: 30,
    defaultAssemblyMinutes: 15,
    defaultWorkingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
    defaultStartMin: 465, // 07:45
    defaultSubjects: CBSE_SUBJECTS,
  },
  ICSE: {
    id: 'ICSE',
    name: 'ICSE / ISC',
    tagline: '8 weekday periods (40 min) with split Physics/Chemistry/Biology & History/Geography.',
    defaultGrades: ['6', '7', '8', '9', '10'],
    defaultWeekdayPeriods: 8,
    defaultSaturdayPeriods: 0,
    defaultPeriodMinutes: 40,
    defaultLunchAfterPeriod: 4,
    defaultLunchMinutes: 30,
    defaultAssemblyMinutes: 15,
    defaultWorkingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
    defaultStartMin: 480, // 08:00
    defaultSubjects: ICSE_SUBJECTS,
  },
  STATE: {
    id: 'STATE',
    name: 'State Board',
    tagline: '8 weekday periods (40 min) + Half-day Saturday (4 periods), 3-language formula.',
    defaultGrades: ['5', '6', '7', '8', '9', '10'],
    defaultWeekdayPeriods: 8,
    defaultSaturdayPeriods: 4,
    defaultPeriodMinutes: 40,
    defaultLunchAfterPeriod: 4,
    defaultLunchMinutes: 30,
    defaultAssemblyMinutes: 15,
    defaultWorkingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
    defaultStartMin: 480,
    defaultSubjects: STATE_SUBJECTS,
  },
};

export function createStarterTimetable(board: BoardPreset): TimetableInput {
  const meta = BOARD_PRESETS[board];
  const { slots, endMin } = buildShiftSlots({
    startMin: meta.defaultStartMin,
    numPeriods: meta.defaultWeekdayPeriods,
    periodDuration: meta.defaultPeriodMinutes,
    lunchAfterPeriod: meta.defaultLunchAfterPeriod,
    lunchDuration: meta.defaultLunchMinutes,
    assemblyDuration: meta.defaultAssemblyMinutes,
    assemblyLabel: 'Morning Assembly',
  });

  const morningShift: Shift = {
    id: 'shift_morning',
    name: 'Morning Shift',
    startMin: meta.defaultStartMin,
    endMin,
    weekdayPeriods: meta.defaultWeekdayPeriods,
    saturdayPeriods: meta.defaultSaturdayPeriods,
    slots,
  };

  const sections: Section[] = [
    { id: 'sec_9a', shiftId: 'shift_morning', grade: '9', name: '9-A', classTeacherId: 't_eng_1', classTeacherPeriod: 1 },
    { id: 'sec_9b', shiftId: 'shift_morning', grade: '9', name: '9-B', classTeacherId: 't_math_1', classTeacherPeriod: 1 },
    { id: 'sec_10a', shiftId: 'shift_morning', grade: '10', name: '10-A', classTeacherId: 't_sci_1', classTeacherPeriod: 1 },
    { id: 'sec_10b', shiftId: 'shift_morning', grade: '10', name: '10-B', classTeacherId: 't_sst_1', classTeacherPeriod: 1 },
  ];

  const subjects = meta.defaultSubjects.map((s) => ({ ...s }));
  const subById = Object.fromEntries(subjects.map((s) => [s.id, s]));
  const grades = [...meta.defaultGrades];

  const teachers: Teacher[] = [
    {
      id: 't_eng_1',
      name: 'Ms. Ananya Mehta',
      shortCode: 'AM',
      subjectIds: ['sub_eng'],
      eligibleGrades: grades,
      allowedShiftIds: ['shift_morning'],
      maxPeriodsPerDay: 6,
      maxPeriodsPerWeek: 32,
      maxConsecutivePeriods: 3,
      isGuest: false,
      availability: null,
    },
    {
      id: 't_math_1',
      name: 'Mr. Rajesh Kulkarni',
      shortCode: 'RK',
      subjectIds: ['sub_math'],
      eligibleGrades: grades,
      allowedShiftIds: ['shift_morning'],
      maxPeriodsPerDay: 6,
      maxPeriodsPerWeek: 32,
      maxConsecutivePeriods: 3,
      isGuest: false,
      availability: null,
    },
    {
      id: 't_sci_1',
      name: 'Dr. Kavita Nair',
      shortCode: 'KN',
      subjectIds: [subById['sub_sci'] ? 'sub_sci' : 'sub_phy', 'sub_sci_lab'].filter((id) => subById[id]),
      eligibleGrades: grades,
      allowedShiftIds: ['shift_morning'],
      maxPeriodsPerDay: 6,
      maxPeriodsPerWeek: 34,
      maxConsecutivePeriods: 3,
      isGuest: false,
      availability: null,
    },
    {
      id: 't_sst_1',
      name: 'Mr. Suresh Iyer',
      shortCode: 'SI',
      subjectIds: [subById['sub_sst'] ? 'sub_sst' : 'sub_his'].filter((id) => subById[id]),
      eligibleGrades: grades,
      allowedShiftIds: ['shift_morning'],
      maxPeriodsPerDay: 6,
      maxPeriodsPerWeek: 32,
      maxConsecutivePeriods: 3,
      isGuest: false,
      availability: null,
    },
    {
      id: 't_hin_1',
      name: 'Mrs. Sunita Sharma',
      shortCode: 'SS',
      subjectIds: ['sub_hin', ...(subById['sub_lang1'] ? ['sub_lang1'] : [])],
      eligibleGrades: grades,
      allowedShiftIds: ['shift_morning'],
      maxPeriodsPerDay: 6,
      maxPeriodsPerWeek: 32,
      maxConsecutivePeriods: 3,
      isGuest: false,
      availability: null,
    },
    {
      id: 't_comp_1',
      name: 'Mr. Vivek Verma',
      shortCode: 'VV',
      subjectIds: ['sub_comp', ...(subById['sub_comp_lab'] ? ['sub_comp_lab'] : [])],
      eligibleGrades: grades,
      allowedShiftIds: ['shift_morning'],
      maxPeriodsPerDay: 6,
      maxPeriodsPerWeek: 34,
      maxConsecutivePeriods: 3,
      isGuest: false,
      availability: null,
    },
    {
      id: 't_pe_1',
      name: 'Coach Vikram Singh',
      shortCode: 'VS',
      subjectIds: ['sub_pe'],
      eligibleGrades: grades,
      allowedShiftIds: ['shift_morning'],
      maxPeriodsPerDay: 6,
      maxPeriodsPerWeek: 30,
      maxConsecutivePeriods: 3,
      isGuest: false,
      availability: null,
    },
    {
      id: 't_art_1',
      name: 'Mrs. Shalini Bose',
      shortCode: 'SB',
      subjectIds: ['sub_art'],
      eligibleGrades: grades,
      allowedShiftIds: ['shift_morning'],
      maxPeriodsPerDay: 6,
      maxPeriodsPerWeek: 24,
      maxConsecutivePeriods: 3,
      isGuest: true,
      availability: {
        MON: [{ startMin: 480, endMin: 860 }],
        TUE: [{ startMin: 480, endMin: 860 }],
        WED: [{ startMin: 480, endMin: 860 }],
        THU: [{ startMin: 480, endMin: 860 }],
        FRI: [{ startMin: 480, endMin: 860 }],
      },
    },
  ];

  const requirements: CurriculumRequirement[] = [];
  let rc = 1;
  const sciId = subById['sub_sci'] ? 'sub_sci' : 'sub_phy';
  const sstId = subById['sub_sst'] ? 'sub_sst' : 'sub_his';
  const hasHalfSat = meta.defaultSaturdayPeriods > 0;

  for (const sec of sections) {
    const coreEntries: Array<[string, string, boolean]> = [
      ['sub_eng', 't_eng_1', false],
      ['sub_math', 't_math_1', hasHalfSat],
      [sciId, 't_sci_1', false],
      [sstId, 't_sst_1', false],
      ['sub_hin', 't_hin_1', false],
    ];
    for (const [subjId, tid, pinSat] of coreEntries) {
      requirements.push({
        id: `req_${rc++}`,
        sectionId: sec.id,
        subjectId: subjId,
        periodsPerDay: 1,
        blockSize: 1,
        daysPerWeek: null,
        fixedDays: null,
        pinToSaturday: pinSat,
        teacherId: tid,
        resourceId: null,
      });
    }
    // Split PE + Art (fills 1 row on P1-P4: 3d + 3d on 6-day or 2d + 3d on 5-day)
    requirements.push({
      id: `req_${rc++}`,
      sectionId: sec.id,
      subjectId: 'sub_pe',
      periodsPerDay: 1,
      blockSize: 1,
      daysPerWeek: hasHalfSat ? 3 : 2,
      fixedDays: null,
      pinToSaturday: hasHalfSat,
      teacherId: 't_pe_1',
      resourceId: 'res_playground',
    });
    requirements.push({
      id: `req_${rc++}`,
      sectionId: sec.id,
      subjectId: 'sub_art',
      periodsPerDay: 1,
      blockSize: 1,
      daysPerWeek: 3,
      fixedDays: null,
      pinToSaturday: false,
      teacherId: 't_art_1',
      resourceId: 'res_art_room',
    });
    // Double-period split labs (2d x 2p Science Lab + 3d x 2p Computer Lab = 5 weekdays x 2p!)
    requirements.push({
      id: `req_${rc++}`,
      sectionId: sec.id,
      subjectId: 'sub_sci_lab',
      periodsPerDay: 2,
      blockSize: 2,
      daysPerWeek: 2,
      fixedDays: null,
      pinToSaturday: false,
      teacherId: 't_sci_1',
      resourceId: 'res_sci_lab',
    });
    requirements.push({
      id: `req_${rc++}`,
      sectionId: sec.id,
      subjectId: subById['sub_comp_lab'] ? 'sub_comp_lab' : 'sub_comp',
      periodsPerDay: 2,
      blockSize: 2,
      daysPerWeek: 3,
      fixedDays: null,
      pinToSaturday: false,
      teacherId: 't_comp_1',
      resourceId: subById['sub_comp_lab'] ? 'res_comp_lab' : null,
    });
  }

  return {
    schoolName: `New ${meta.name} School`,
    academicYear: '2026-27',
    boardPreset: board,
    gradesOffered: ['9', '10'],
    workingDays: [...meta.defaultWorkingDays],
    shifts: [morningShift],
    resources: DEFAULT_RESOURCES.map((r) => ({ ...r })),
    sections,
    subjects,
    teachers,
    requirements,
    electiveGroups: [],
    lockedPlacements: [],
  };
}
