import type {
  BottleneckItem,
  DayOfWeek,
  FreeSlotInfo,
  GradeParityDiscrepancy,
  SolveResponse,
  TimetableInput,
  UnplacedItem,
  ValidationIssue,
} from '../types/timetable';
import { DAY_LABELS, formatDayList } from '../presets/boardPresets.ts';

export interface DiagnosticFixAction {
  label: string;
  targetStep: 1 | 2 | 3 | 4;
  teacherId?: string;
  sectionId?: string;
  subjectId?: string;
  grade?: string;
}

export interface FriendlyDiagnostic {
  id: string;
  severity: 'must_fix' | 'warning';
  category: string;
  message: string;
  action?: DiagnosticFixAction;
}

export interface GroupedDiagnostics {
  mustFix: Array<{ category: string; items: FriendlyDiagnostic[] }>;
  warnings: Array<{ category: string; items: FriendlyDiagnostic[] }>;
  mustFixCount: number;
  warningCount: number;
}

function joinNatural(items: string[]): string {
  const uniq = Array.from(new Set(items));
  if (uniq.length === 0) return '';
  if (uniq.length === 1) return uniq[0];
  if (uniq.length === 2) return `${uniq[0]} and ${uniq[1]}`;
  return `${uniq.slice(0, -1).join(', ')} and ${uniq[uniq.length - 1]}`;
}

function groupByCategory(items: FriendlyDiagnostic[]) {
  const map = new Map<string, FriendlyDiagnostic[]>();
  for (const item of items) {
    const list = map.get(item.category) ?? [];
    list.push(item);
    map.set(item.category, list);
  }
  return Array.from(map.entries()).map(([category, list]) => ({ category, items: list }));
}

function getTeacher(input: TimetableInput, id?: string) {
  return id ? input.teachers.find((t) => t.id === id) : undefined;
}
function getSection(input: TimetableInput, id?: string) {
  return id ? input.sections.find((s) => s.id === id) : undefined;
}
function getSubject(input: TimetableInput, id?: string) {
  return id ? input.subjects.find((s) => s.id === id) : undefined;
}
function getResource(input: TimetableInput, id?: string) {
  return id ? input.resources.find((r) => r.id === id) : undefined;
}

/**
 * Cleans any leftover technical terms or internal codes so users only ever read plain English.
 */
function sanitizePlainEnglish(text: string): string {
  return text
    .replace(/\[?[A-Z]{2,}(?:_[A-Z0-9]+)+\]?\s*:?\s*/g, '')
    .replace(/\bblockSize\b/gi, 'period length')
    .replace(/\bpinToSaturday\b/gi, 'Saturday setting')
    .replace(/\bdaysPerWeek\b/gi, 'days a week')
    .replace(/\bvalid daily period\(s\)\b/gi, 'open periods')
    .replace(/\bperiod-days\b/gi, 'periods')
    .replace(/\bslots?\b/gi, 'periods')
    .replace(/\s+/g, ' ')
    .trim();
}

function translateBottleneck(b: BottleneckItem, input: TimetableInput, idx: number): FriendlyDiagnostic {
  const firstId = b.entityIds[0];
  const teacher = getTeacher(input, firstId);
  const section = getSection(input, firstId);
  const resource = getResource(input, firstId);

  switch (b.code) {
    case 'TEACHER_WEEKLY_OVERLOAD': {
      const m = b.message.match(/(\d+)\s+periods.*?limit(?:\s+of|\s+is)\s+(\d+)/i);
      const assigned = m ? Number(m[1]) : null;
      const limit = m ? Number(m[2]) : teacher?.maxPeriodsPerWeek ?? null;
      const overBy = assigned && limit ? Math.max(1, assigned - limit) : null;
      const name = teacher?.name || 'This teacher';
      return {
        id: `bn_${idx}`,
        severity: 'must_fix',
        category: 'Teacher workload',
        message:
          assigned && limit && overBy
            ? `${name} is assigned ${assigned} periods a week, but their limit is ${limit}. Give ${overBy} periods to another teacher or raise their limit.`
            : `${name} has too many periods assigned this week. Give some classes to another teacher or raise their weekly limit.`,
        action: teacher
          ? { label: `Edit ${teacher.shortCode}'s limit`, targetStep: 2, teacherId: teacher.id }
          : { label: 'Open Teachers', targetStep: 2 },
      };
    }

    case 'TEACHER_AVAILABILITY_SHORTAGE': {
      const name = teacher?.name || 'This teacher';
      const code = teacher?.shortCode || name;
      const missingDayMatch = b.message.match(/not free on ([^.]+)\./i);
      if (missingDayMatch) {
        return {
          id: `bn_${idx}`,
          severity: 'must_fix',
          category: 'Teacher availability',
          message: `${name} has more classes than their free days allow. Teacher ${code} is not free on ${missingDayMatch[1]}. Make ${code} free on ${missingDayMatch[1]} or choose another teacher.`,
          action: teacher
            ? { label: `Edit ${code}'s free days`, targetStep: 2, teacherId: teacher.id }
            : { label: 'Open Teachers', targetStep: 2 },
        };
      }
      return {
        id: `bn_${idx}`,
        severity: 'must_fix',
        category: 'Teacher availability',
        message: `${name} does not have enough free hours for all their assigned classes. Open more free hours for ${code} or share classes with another teacher.`,
        action: teacher
          ? { label: `Edit ${code}'s hours`, targetStep: 2, teacherId: teacher.id }
          : { label: 'Open Teachers', targetStep: 2 },
      };
    }

    case 'TEACHER_SHIFT_MISMATCH': {
      const name = teacher?.name || 'This teacher';
      const code = teacher?.shortCode || name;
      return {
        id: `bn_${idx}`,
        severity: 'must_fix',
        category: 'Teacher shifts',
        message: `${name} is assigned to a shift they are not enabled for. Turn on that shift for ${code} or choose another teacher.`,
        action: teacher
          ? { label: `Edit ${code}'s shifts`, targetStep: 2, teacherId: teacher.id }
          : { label: 'Open Teachers', targetStep: 2 },
      };
    }

    case 'TEACHER_SATURDAY_PIN_OVERLOAD': {
      const name = teacher?.name || 'This teacher';
      return {
        id: `bn_${idx}`,
        severity: 'must_fix',
        category: 'Saturday schedule',
        message: `${name} has more classes fixed on Saturday than there are Saturday periods. Remove Saturday from one class or assign another teacher.`,
        action: { label: 'Review Saturday classes', targetStep: 3 },
      };
    }

    case 'UNASSIGNED_TEACHERS': {
      const unassignedReqs = input.requirements.filter((r) => !r.teacherId);
      const secNames = unassignedReqs
        .map((r) => getSection(input, r.sectionId)?.name)
        .filter((x): x is string => Boolean(x));
      const firstSec = unassignedReqs[0] ? getSection(input, unassignedReqs[0].sectionId) : undefined;
      const count = unassignedReqs.length || b.entityIds.length;
      return {
        id: `bn_${idx}`,
        severity: 'must_fix',
        category: 'Missing teachers',
        message: `${count} subject${count === 1 ? ' has' : 's have'} no teacher chosen${secNames.length > 0 ? ` in Class ${joinNatural(secNames.slice(0, 4))}` : ''}. Pick a teacher or click Auto-Assign.`,
        action: {
          label: firstSec ? `Open Class ${firstSec.name}` : 'Assign teachers',
          targetStep: 3,
          sectionId: firstSec?.id,
        },
      };
    }

    case 'SECTION_SLOT_SHORTAGE':
    case 'SECTION_DAY_OVERLOAD': {
      const secName = section?.name || 'This class';
      return {
        id: `bn_${idx}`,
        severity: 'must_fix',
        category: 'Class workload',
        message: `Class ${secName} has more subjects than fit in the school day. Remove a period, split an activity across days, or add a period to the shift.`,
        action: section
          ? { label: `Fix Class ${section.name}`, targetStep: 3, sectionId: section.id }
          : { label: 'Review classes', targetStep: 3 },
      };
    }

    case 'SATURDAY_PIN_OVERLOAD': {
      const secName = section?.name || 'This class';
      return {
        id: `bn_${idx}`,
        severity: 'must_fix',
        category: 'Saturday schedule',
        message: `Class ${secName} has too many subjects fixed on Saturday. Uncheck Saturday on one subject or add more Saturday periods.`,
        action: section
          ? { label: `Edit Class ${section.name}`, targetStep: 3, sectionId: section.id }
          : { label: 'Edit Saturday periods', targetStep: 1 },
      };
    }

    case 'SUBJECT_ONLY_IN_SKIPPED_SATURDAY_PERIOD': {
      const secName = section?.name || 'This class';
      return {
        id: `bn_${idx}`,
        severity: 'must_fix',
        category: 'Saturday schedule',
        message: `A subject in Class ${secName} is set only for Saturday, but this shift has no Saturday periods. Add weekday days or turn on Saturday periods.`,
        action: section
          ? { label: `Edit Class ${section.name}`, targetStep: 3, sectionId: section.id }
          : { label: 'Edit shift days', targetStep: 1 },
      };
    }

    case 'RESOURCE_CAPACITY_SHORTAGE': {
      const resName = resource?.name || 'A lab or shared room';
      return {
        id: `bn_${idx}`,
        severity: 'must_fix',
        category: 'Labs & rooms',
        message: `${resName} does not have enough rooms for all classes that need it. Increase the room count or reduce lab periods.`,
        action: { label: 'Edit labs & rooms', targetStep: 3 },
      };
    }

    case 'CLASS_TEACHER_OVERLAP': {
      const name = teacher?.name || 'This teacher';
      return {
        id: `bn_${idx}`,
        severity: 'must_fix',
        category: 'Class Teacher Period 1',
        message: `${name} is Class Teacher for two classes that both have Period 1 at the same time. Pick a different Class Teacher for one class.`,
        action: {
          label: 'Change Class Teacher',
          targetStep: 3,
          sectionId: b.entityIds[1],
        },
      };
    }

    case 'FREE_PERIOD_DETECTED': {
      const secName = section?.name || 'This class';
      return {
        id: `bn_${idx}`,
        severity: 'warning',
        category: 'Free periods',
        message: `Class ${secName} has open periods that will show as Free in the timetable. Add a subject or leave them free.`,
        action: section
          ? { label: `Open Class ${section.name}`, targetStep: 3, sectionId: section.id }
          : { label: 'Review classes', targetStep: 3 },
      };
    }

    case 'STREAM_UNEQUAL_SUBJECT_COUNT': {
      return {
        id: `bn_${idx}`,
        severity: 'warning',
        category: 'Class 11–12 streams',
        message: sanitizePlainEnglish(b.message),
        action: section
          ? { label: `Open ${section.streamName || section.name}`, targetStep: 3, sectionId: section.id }
          : { label: 'Review streams', targetStep: 3 },
      };
    }

    case 'SOLVER_TIMED_OUT_RETRY': {
      return {
        id: `bn_${idx}`,
        severity: 'warning',
        category: 'Timed out',
        message:
          'Generating took too long to finish — we do not know if there is a conflict. Click Regenerate to try again.',
        action: { label: 'Try again', targetStep: 4 },
      };
    }

    default: {
      return {
        id: `bn_${idx}`,
        severity: b.severity === 'HARD' ? 'must_fix' : 'warning',
        category: b.severity === 'HARD' ? 'Schedule conflict' : 'Notice',
        message: sanitizePlainEnglish(b.message),
        action: section
          ? { label: `Open Class ${section.name}`, targetStep: 3, sectionId: section.id }
          : teacher
            ? { label: `Edit ${teacher.shortCode}`, targetStep: 2, teacherId: teacher.id }
            : undefined,
      };
    }
  }
}

export function friendlyIssueMessage(issue: ValidationIssue, input: TimetableInput): FriendlyDiagnostic {
  const teacher = issue.entityIds.map((id) => getTeacher(input, id)).find(Boolean);
  const section = issue.entityIds.map((id) => getSection(input, id)).find(Boolean);
  const subject = issue.entityIds.map((id) => getSubject(input, id)).find(Boolean);
  const resource = issue.entityIds.map((id) => getResource(input, id)).find(Boolean);
  const dayText = issue.day ? DAY_LABELS[issue.day] : null;
  const periodText = issue.periodNumber ? `Period ${issue.periodNumber}` : null;

  const baseId = `iss_${issue.code}_${issue.entityIds.join('_')}_${issue.day ?? ''}_${issue.periodNumber ?? ''}`;

  switch (issue.code) {
    case 'TEACHER_CLASH':
      return {
        id: baseId,
        severity: 'must_fix',
        category: 'Teacher clash',
        message: `${teacher?.name || 'This teacher'} already has another class${dayText ? ` on ${dayText}` : ''}${periodText ? ` in ${periodText}` : ''}. Pick a different period or swap another subject.`,
        action: teacher ? { label: `Open ${teacher.shortCode}`, targetStep: 2, teacherId: teacher.id } : undefined,
      };
    case 'SECTION_CLASH':
      return {
        id: baseId,
        severity: 'must_fix',
        category: 'Class clash',
        message: `Class ${section?.name || ''} already has a subject${dayText ? ` on ${dayText}` : ''}${periodText ? ` in ${periodText}` : ''}. Move one subject to another period.`,
        action: section ? { label: `Open Class ${section.name}`, targetStep: 3, sectionId: section.id } : undefined,
      };
    case 'RESOURCE_CAPACITY_EXCEEDED':
      return {
        id: baseId,
        severity: 'must_fix',
        category: 'Labs & rooms',
        message: `${resource?.name || 'This lab or room'} is already full${dayText ? ` on ${dayText}` : ''}${periodText ? ` in ${periodText}` : ''}. Move one class or add another room.`,
        action: { label: 'Edit labs & rooms', targetStep: 3 },
      };
    case 'DOUBLE_PERIOD_CROSSES_BREAK':
      return {
        id: baseId,
        severity: 'must_fix',
        category: 'Double-period labs',
        message: `A double-period lab cannot cross the lunch break. Move it to two back-to-back periods before or after lunch.`,
        action: { label: 'Check lunch timing', targetStep: 1 },
      };
    case 'STREAM_SYNC_MISALIGNED':
      return {
        id: baseId,
        severity: 'must_fix',
        category: 'Class 11–12 streams',
        message: `Stream subjects in the same group must stay in the same period row. Move the whole stream group together.`,
      };
    case 'TEACHER_DAILY_LIMIT_EXCEEDED':
      return {
        id: baseId,
        severity: 'must_fix',
        category: 'Teacher workload',
        message: `${teacher?.name || 'This teacher'} is over their daily period limit${dayText ? ` on ${dayText}` : ''}. Move a class to another day or raise their daily limit.`,
        action: teacher ? { label: `Edit ${teacher.shortCode}'s limit`, targetStep: 2, teacherId: teacher.id } : undefined,
      };
    case 'TEACHER_WEEKLY_LIMIT_EXCEEDED':
      return {
        id: baseId,
        severity: 'must_fix',
        category: 'Teacher workload',
        message: `${teacher?.name || 'This teacher'} is over their weekly period limit. Give a class to another teacher or raise their weekly limit.`,
        action: teacher ? { label: `Edit ${teacher.shortCode}'s limit`, targetStep: 2, teacherId: teacher.id } : undefined,
      };
    case 'TEACHER_UNAVAILABLE':
      return {
        id: baseId,
        severity: 'must_fix',
        category: 'Teacher availability',
        message: `Teacher ${teacher?.shortCode || teacher?.name || ''} is not free${dayText ? ` on ${dayText}` : ''}${periodText ? ` during ${periodText}` : ''}. Make them free then or choose another period.`,
        action: teacher ? { label: `Edit ${teacher.shortCode}'s hours`, targetStep: 2, teacherId: teacher.id } : undefined,
      };
    case 'PINNED_SATURDAY_NOT_MET':
      return {
        id: baseId,
        severity: 'must_fix',
        category: 'Saturday schedule',
        message: `${subject?.name || 'This subject'} is set to run on Saturday, so it must stay in the morning Saturday periods. Drop it in an earlier period or uncheck Saturday.`,
        action: section ? { label: `Open Class ${section.name}`, targetStep: 3, sectionId: section.id } : undefined,
      };
    case 'TEACHER_MAX_CONSECUTIVE_EXCEEDED':
      return {
        id: baseId,
        severity: 'warning',
        category: 'Back-to-back teaching',
        message: sanitizePlainEnglish(issue.message).replace(/^Teacher\s+'([^']+)'/, '$1'),
        action: teacher ? { label: `Edit ${teacher.shortCode}`, targetStep: 2, teacherId: teacher.id } : undefined,
      };
    case 'SAME_SUBJECT_CONSECUTIVE':
      return {
        id: baseId,
        severity: 'warning',
        category: 'Back-to-back subjects',
        message: sanitizePlainEnglish(issue.message),
      };
    case 'GRADE_WEEKLY_PARITY_MISMATCH':
      return {
        id: baseId,
        severity: 'warning',
        category: 'Equal periods per grade',
        message: sanitizePlainEnglish(issue.message),
        action: section ? { label: `Open Class ${section.name}`, targetStep: 3, sectionId: section.id } : undefined,
      };
    default:
      return {
        id: baseId,
        severity: issue.severity === 'HARD' ? 'must_fix' : 'warning',
        category: issue.severity === 'HARD' ? 'Schedule conflict' : 'Notice',
        message: sanitizePlainEnglish(issue.message),
      };
  }
}

/**
 * Extracts subject name from an UnplacedItem label (`"6-A - Regional Language"` -> `"Regional Language"`).
 */
function extractSubjectFromUnplaced(u: UnplacedItem, input: TimetableInput): string {
  const req = input.requirements.find((r) => r.id === u.demandId);
  if (req) {
    const subj = getSubject(input, req.subjectId);
    if (subj) return subj.name;
  }
  const dashIdx = u.label.indexOf(' - ');
  return dashIdx >= 0 ? u.label.slice(dashIdx + 3).trim() : u.label;
}

/**
 * Builds clean, plain-English, deduplicated and grouped diagnostics:
 * - Zero technical terms or error codes
 * - Groups identical unplaced subjects across classes into ONE card
 * - Groups consecutive teacher warnings across days into ONE card per teacher
 * - Separates Must Fix from Warnings with direct buttons to the fix
 */
export function buildFriendlyDiagnostics(params: {
  input: TimetableInput;
  lastSolve: SolveResponse | null;
  liveHardViolations: ValidationIssue[];
  liveSoftWarnings: ValidationIssue[];
  liveFreeSlots: FreeSlotInfo[];
}): GroupedDiagnostics {
  const { input, lastSolve, liveHardViolations, liveSoftWarnings, liveFreeSlots } = params;
  const mustFix: FriendlyDiagnostic[] = [];
  const warnings: FriendlyDiagnostic[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: FriendlyDiagnostic) => {
    const key = `${item.severity}|${item.category}|${item.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (item.severity === 'must_fix') mustFix.push(item);
    else warnings.push(item);
  };

  // 1. Live hard clashes
  for (const h of liveHardViolations) {
    pushUnique(friendlyIssueMessage(h, input));
  }

  // 2. Group unplaced subjects sharing the SAME subject + teacher + reason into ONE card!
  // Example: "Regional Language is missing for Class 6-A, 7-A, 8-A and 9-A. Teacher SB is not free on Saturday. Make SB free on Saturday or choose another teacher."
  if (lastSolve && lastSolve.unplacedItems.length > 0) {
    const groupedUnplaced = new Map<
      string,
      {
        subjectName: string;
        sectionNames: string[];
        firstSectionId?: string;
        teacherId?: string;
        reason: string;
      }
    >();

    for (const u of lastSolve.unplacedItems) {
      const subjectName = extractSubjectFromUnplaced(u, input);
      const teacherId = u.teacherIds[0];
      const rawReason =
        u.possibleReasons[0] ||
        'We could not pinpoint one single cause. Try unlocking a period or clicking Regenerate.';
      const reason = sanitizePlainEnglish(rawReason);
      const key = `${subjectName}|${teacherId || ''}|${reason}`;

      const entry = groupedUnplaced.get(key) ?? {
        subjectName,
        sectionNames: [],
        firstSectionId: u.sectionIds[0],
        teacherId,
        reason,
      };
      for (const sid of u.sectionIds) {
        const sec = getSection(input, sid);
        entry.sectionNames.push(sec?.name || sid);
      }
      groupedUnplaced.set(key, entry);
    }

    let gIdx = 0;
    for (const grp of groupedUnplaced.values()) {
      const teacher = getTeacher(input, grp.teacherId);
      const secList = joinNatural(grp.sectionNames);
      const classPrefix = grp.sectionNames.length > 0 ? ` for Class ${secList}` : '';
      const message = `${grp.subjectName} is missing${classPrefix}. ${grp.reason}`;
      const action: DiagnosticFixAction = teacher
        ? {
            label: `Edit ${teacher.shortCode}'s schedule`,
            targetStep: 2,
            teacherId: teacher.id,
          }
        : grp.firstSectionId
          ? {
              label: `Open Class ${grp.sectionNames[0]}`,
              targetStep: 3,
              sectionId: grp.firstSectionId,
            }
          : { label: 'Review classes', targetStep: 3 };

      pushUnique({
        id: `unp_grp_${gIdx++}`,
        severity: 'must_fix',
        category: 'Missing subjects',
        message,
        action,
      });
    }
  }

  // 3. Pre-check bottlenecks (skip redundant ones already explained by grouped unplaced cards if exact same teacher)
  if (lastSolve) {
    lastSolve.precheckBottlenecks.forEach((b, idx) => {
      if (b.code === 'FREE_PERIOD_DETECTED' && liveFreeSlots.length > 0) return;
      pushUnique(translateBottleneck(b, input, idx));
    });

    // 4. Same-grade weekly period differences (Warning)
    for (const d of lastSolve.gradeParityDiscrepancies as GradeParityDiscrepancy[]) {
      const sec = input.sections.find((s) => s.grade === d.grade && s.shiftId === d.shiftId);
      const countsText = Object.entries(d.sectionCounts)
        .map(([name, cnt]) => `${name} gets ${cnt}`)
        .join(', ');
      pushUnique({
        id: `par_${d.shiftId}_${d.grade}_${d.subjectId}`,
        severity: 'warning',
        category: 'Equal periods per grade',
        message: `Class ${d.grade} ${d.subjectName} has unequal weekly periods (${countsText}). Fix it on Saturday or adjust other Saturday classes to match.`,
        action: sec ? { label: `Open Class ${d.grade}`, targetStep: 3, sectionId: sec.id } : undefined,
      });
    }
  }

  // 5. Free periods grouped per class (without the word "slots")
  const freeBySec = new Map<string, { secName: string; secId: string; count: number; samples: string[] }>();
  for (const fs of liveFreeSlots) {
    const cur = freeBySec.get(fs.sectionId) ?? {
      secName: fs.sectionName,
      secId: fs.sectionId,
      count: 0,
      samples: [],
    };
    cur.count += fs.freeDays.length;
    if (cur.samples.length < 2) {
      cur.samples.push(`Period ${fs.periodNumber} on ${formatDayList(fs.freeDays)}`);
    }
    freeBySec.set(fs.sectionId, cur);
  }
  for (const entry of freeBySec.values()) {
    pushUnique({
      id: `free_${entry.secId}`,
      severity: 'warning',
      category: 'Free periods',
      message: `Class ${entry.secName} has ${entry.count} free period${entry.count === 1 ? '' : 's'} (${entry.samples.join(', ')}). Add a subject or leave them free.`,
      action: { label: `Open Class ${entry.secName}`, targetStep: 3, sectionId: entry.secId },
    });
  }

  // 6. Group consecutive-teaching soft warnings per teacher into ONE concise card!
  const consecByTeacher = new Map<string, { teacherId: string; days: DayOfWeek[]; maxRun: number; limit: number }>();
  for (const w of liveSoftWarnings) {
    if (w.code === 'GRADE_WEEKLY_PARITY_MISMATCH') continue;
    if (w.code === 'TEACHER_MAX_CONSECUTIVE_EXCEEDED' && w.entityIds[0] && w.day) {
      const tid = w.entityIds[0];
      const t = getTeacher(input, tid);
      const runMatch = w.message.match(/teaches (\d+) consecutive/i);
      const run = runMatch ? Number(runMatch[1]) : (t?.maxConsecutivePeriods ?? 3) + 1;
      const cur = consecByTeacher.get(tid) ?? {
        teacherId: tid,
        days: [],
        maxRun: run,
        limit: t?.maxConsecutivePeriods ?? 3,
      };
      if (!cur.days.includes(w.day)) cur.days.push(w.day);
      cur.maxRun = Math.max(cur.maxRun, run);
      consecByTeacher.set(tid, cur);
    } else {
      pushUnique(friendlyIssueMessage(w, input));
    }
  }
  for (const entry of consecByTeacher.values()) {
    const t = getTeacher(input, entry.teacherId);
    const name = t?.name || 'This teacher';
    const dayStr = joinNatural(entry.days.map((d) => DAY_LABELS[d]));
    pushUnique({
      id: `consec_${entry.teacherId}`,
      severity: 'warning',
      category: 'Back-to-back teaching',
      message: `${name} teaches ${entry.maxRun} periods in a row on ${dayStr} (recommended limit is ${entry.limit}). Swap one period to add a break.`,
      action: t ? { label: `Edit ${t.shortCode}`, targetStep: 2, teacherId: t.id } : undefined,
    });
  }

  return {
    mustFix: groupByCategory(mustFix),
    warnings: groupByCategory(warnings),
    mustFixCount: mustFix.length,
    warningCount: warnings.length,
  };
}
