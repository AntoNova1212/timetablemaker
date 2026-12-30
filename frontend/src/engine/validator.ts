import type {
  DayOfWeek,
  FreeSlotInfo,
  MasterPlacement,
  Shift,
  ShiftSlot,
  Teacher,
  TimetableInput,
  ValidationIssue,
} from '../types/timetable';

export const DAY_ORDER: Record<DayOfWeek, number> = {
  MON: 0,
  TUE: 1,
  WED: 2,
  THU: 3,
  FRI: 4,
  SAT: 5,
};

export function getShiftActivePeriods(
  shift: Shift,
  day: DayOfWeek,
  workingDays: DayOfWeek[],
): number {
  if (!workingDays.includes(day)) return 0;
  if (day === 'SAT') return shift.saturdayPeriods ?? 0;
  return shift.weekdayPeriods ?? 8;
}

export function getPeriodSlotsByNumber(
  shift: Shift,
): Map<number, { pos: number; slot: ShiftSlot }> {
  const result = new Map<number, { pos: number; slot: ShiftSlot }>();
  let autoPeriod = 0;
  shift.slots.forEach((slot, pos) => {
    if (slot.kind === 'PERIOD') {
      autoPeriod += 1;
      const pnum = slot.periodNumber ?? autoPeriod;
      result.set(pnum, { pos, slot });
    }
  });
  return result;
}

export function getBlockTimeWindow(
  shift: Shift,
  startPeriod: number,
  blockSpan: number,
): { window: [number, number] | null; error: string | null } {
  const maxP = shift.weekdayPeriods ?? 8;
  if (startPeriod < 1 || startPeriod + blockSpan - 1 > maxP) {
    return { window: null, error: 'OUT_OF_SHIFT_BOUNDS' };
  }
  const periodMap = getPeriodSlotsByNumber(shift);
  const positions: number[] = [];
  let startMin = Number.POSITIVE_INFINITY;
  let endMin = -1;

  for (let p = startPeriod; p < startPeriod + blockSpan; p += 1) {
    const found = periodMap.get(p);
    if (!found) return { window: null, error: 'MISSING_PERIOD_SLOT' };
    positions.push(found.pos);
    startMin = Math.min(startMin, found.slot.startMin);
    endMin = Math.max(endMin, found.slot.endMin);
  }
  for (let i = 0; i < positions.length - 1; i += 1) {
    if (positions[i + 1] !== positions[i] + 1) {
      return { window: null, error: 'CROSSES_BREAK' };
    }
  }
  return { window: [startMin, endMin], error: null };
}

export function getEffectiveDays(
  shift: Shift,
  workingDays: DayOfWeek[],
  days: DayOfWeek[],
  startPeriod: number,
  blockSpan: number,
): DayOfWeek[] {
  const eff: DayOfWeek[] = [];
  for (const d of days) {
    const cap = getShiftActivePeriods(shift, d, workingDays);
    if (cap > 0 && startPeriod + blockSpan - 1 <= cap) {
      eff.push(d);
    }
  }
  return Array.from(new Set(eff)).sort((a, b) => DAY_ORDER[a] - DAY_ORDER[b]);
}

export function intervalsOverlap(a: [number, number], b: [number, number]): boolean {
  return a[0] < b[1] && b[0] < a[1];
}

export function isTeacherAvailableForWindow(
  teacher: Teacher,
  day: DayOfWeek,
  window: [number, number],
): boolean {
  if (!teacher.availability) return true;
  const dayWins = teacher.availability[day];
  if (!dayWins || dayWins.length === 0) return false;
  const [wStart, wEnd] = window;
  return dayWins.some((tw) => tw.startMin <= wStart && tw.endMin >= wEnd);
}

export function computeFreeSlots(
  input: TimetableInput,
  placements: MasterPlacement[],
): FreeSlotInfo[] {
  const shifts = new Map(input.shifts.map((s) => [s.id, s]));
  const occupied = new Map<string, Set<DayOfWeek>>();

  for (const pl of placements) {
    const sh = shifts.get(pl.shiftId);
    if (!sh) continue;
    const eff = getEffectiveDays(
      sh,
      input.workingDays,
      pl.days,
      pl.periodNumber,
      pl.blockSpan,
    );
    for (const secId of pl.sectionIds) {
      for (let p = pl.periodNumber; p < pl.periodNumber + pl.blockSpan; p += 1) {
        const key = `${secId}|${p}`;
        const set = occupied.get(key) ?? new Set<DayOfWeek>();
        eff.forEach((d) => set.add(d));
        occupied.set(key, set);
      }
    }
  }

  const freeSlots: FreeSlotInfo[] = [];
  for (const sec of input.sections) {
    const sh = shifts.get(sec.shiftId);
    if (!sh) continue;
    for (let p = 1; p <= sh.weekdayPeriods; p += 1) {
      const activeDays = input.workingDays.filter(
        (d) => p <= getShiftActivePeriods(sh, d, input.workingDays),
      );
      const occ = occupied.get(`${sec.id}|${p}`) ?? new Set<DayOfWeek>();
      const freeDays = activeDays
        .filter((d) => !occ.has(d))
        .sort((a, b) => DAY_ORDER[a] - DAY_ORDER[b]);
      if (freeDays.length > 0) {
        freeSlots.push({
          shiftId: sec.shiftId,
          sectionId: sec.id,
          sectionName: sec.name,
          periodNumber: p,
          freeDays,
        });
      }
    }
  }
  return freeSlots;
}

export function validateSchedule(
  input: TimetableInput,
  placements: MasterPlacement[],
): { hardViolations: ValidationIssue[]; softWarnings: ValidationIssue[] } {
  const hard: ValidationIssue[] = [];
  const soft: ValidationIssue[] = [];

  const shifts = new Map(input.shifts.map((s) => [s.id, s]));
  const resources = new Map(input.resources.map((r) => [r.id, r]));
  const sections = new Map(input.sections.map((s) => [s.id, s]));
  const subjects = new Map(input.subjects.map((s) => [s.id, s]));
  const teachers = new Map(input.teachers.map((t) => [t.id, t]));
  const reqById = new Map(input.requirements.map((r) => [r.id, r]));
  const egById = new Map(input.electiveGroups.map((g) => [g.id, g]));

  // 1. Config check: periodsPerDay divisible by blockSize
  for (const req of input.requirements) {
    const bs = req.blockSize ?? 1;
    if (bs <= 0 || req.periodsPerDay <= 0 || req.periodsPerDay % bs !== 0) {
      hard.push({
        severity: 'HARD',
        code: 'PERIODS_NOT_DIVISIBLE_BY_BLOCK_SIZE',
        message: `Requirement '${req.id}' has periodsPerDay=${req.periodsPerDay} not divisible by blockSize=${bs}.`,
        placementIds: [],
        entityIds: [req.id],
      });
    }
  }
  for (const grp of input.electiveGroups) {
    const bs = grp.blockSize ?? 1;
    if (bs <= 0 || grp.periodsPerDay <= 0 || grp.periodsPerDay % bs !== 0) {
      hard.push({
        severity: 'HARD',
        code: 'PERIODS_NOT_DIVISIBLE_BY_BLOCK_SIZE',
        message: `Elective group '${grp.id}' has periodsPerDay=${grp.periodsPerDay} not divisible by blockSize=${bs}.`,
        placementIds: [],
        entityIds: [grp.id],
      });
    }
  }

  const sectionDayPeriod = new Map<string, string[]>();
  const teacherDayIntervals = new Map<
    string,
    Array<{
      placementId: string;
      startMin: number;
      endMin: number;
      shiftId: string;
      periodStart: number;
      span: number;
    }>
  >();
  const resourceDayIntervals = new Map<
    string,
    Array<{ placementId: string; startMin: number; endMin: number }>
  >();
  const teacherDayPeriods = new Map<string, number>();
  const teacherWeekPeriods = new Map<string, number>();
  const sectionDaySubjects = new Map<
    string,
    Array<{ periodStart: number; span: number; subjectId: string; placementId: string }>
  >();

  for (const pl of placements) {
    const span = pl.blockSpan ?? 1;
    const shift = shifts.get(pl.shiftId);
    if (!shift) {
      hard.push({
        severity: 'HARD',
        code: 'INVALID_SLOT',
        message: `Placement '${pl.id}' references unknown shift '${pl.shiftId}'.`,
        periodNumber: pl.periodNumber,
        placementIds: [pl.id],
        entityIds: [],
      });
      continue;
    }

    const { window, error } = getBlockTimeWindow(shift, pl.periodNumber, span);
    if (error === 'CROSSES_BREAK') {
      hard.push({
        severity: 'HARD',
        code: 'BREAK_SPLIT_VIOLATION',
        message: `Placement '${pl.id}' (span ${span}) starting at Period ${pl.periodNumber} crosses a break.`,
        periodNumber: pl.periodNumber,
        placementIds: [pl.id],
        entityIds: [],
      });
      continue;
    }
    if (!window) {
      hard.push({
        severity: 'HARD',
        code: 'INVALID_SLOT',
        message: `Placement '${pl.id}' at Period ${pl.periodNumber} (span ${span}) is out of shift bounds.`,
        periodNumber: pl.periodNumber,
        placementIds: [pl.id],
        entityIds: [],
      });
      continue;
    }

    for (const secId of pl.sectionIds) {
      const sec = sections.get(secId);
      if (sec && sec.shiftId !== pl.shiftId) {
        hard.push({
          severity: 'HARD',
          code: 'INVALID_SLOT',
          message: `Section '${secId}' belongs to shift '${sec.shiftId}', not '${pl.shiftId}'.`,
          periodNumber: pl.periodNumber,
          placementIds: [pl.id],
          entityIds: [secId],
        });
      }
    }

    const days = pl.days?.length ? pl.days : input.workingDays;
    const effDays = getEffectiveDays(shift, input.workingDays, days, pl.periodNumber, span);
    const satCap = getShiftActivePeriods(shift, 'SAT', input.workingDays);

    if (effDays.length === 0) {
      hard.push({
        severity: 'HARD',
        code: 'SUBJECT_ONLY_IN_SKIPPED_SATURDAY_PERIOD',
        message: `Placement '${pl.id}' at Period ${pl.periodNumber} only runs on skipped half-day Saturday periods (P1–P${satCap}).`,
        day: 'SAT',
        periodNumber: pl.periodNumber,
        placementIds: [pl.id],
        entityIds: [...pl.sectionIds, ...pl.subjectIds],
      });
      continue;
    }

    const srcObj = pl.requirementId
      ? reqById.get(pl.requirementId)
      : pl.electiveGroupId
        ? egById.get(pl.electiveGroupId)
        : undefined;
    const pinnedSat = Boolean(srcObj?.pinToSaturday);

    if (pinnedSat && input.workingDays.includes('SAT') && satCap > 0 && !effDays.includes('SAT')) {
      hard.push({
        severity: 'HARD',
        code: 'PINNED_SATURDAY_NOT_MET',
        message: `Placement '${pl.id}' is pinned to Saturday and must be in P1–P${satCap} including SAT.`,
        day: 'SAT',
        periodNumber: pl.periodNumber,
        placementIds: [pl.id],
        entityIds: [...pl.sectionIds, ...pl.subjectIds],
      });
    } else if (
      days.includes('SAT') &&
      input.workingDays.includes('SAT') &&
      satCap > 0 &&
      satCap < shift.weekdayPeriods &&
      !effDays.includes('SAT') &&
      days.length < input.workingDays.length
    ) {
      soft.push({
        severity: 'SOFT',
        code: 'HALF_DAY_SATURDAY_SLICE_SKIPPED',
        message: `Split placement '${pl.id}' includes SAT, but Period ${pl.periodNumber} is skipped on half-day Saturday (P1–P${satCap}).`,
        day: 'SAT',
        periodNumber: pl.periodNumber,
        placementIds: [pl.id],
        entityIds: [...pl.sectionIds, ...pl.subjectIds],
      });
    }

    const isElective = Boolean(pl.electiveGroupId);

    for (const day of effDays) {
      for (const secId of pl.sectionIds) {
        for (let p = pl.periodNumber; p < pl.periodNumber + span; p += 1) {
          const key = `${secId}|${day}|${p}`;
          const list = sectionDayPeriod.get(key) ?? [];
          list.push(pl.id);
          sectionDayPeriod.set(key, list);
        }
        if (!isElective && pl.subjectIds.length > 0) {
          const key = `${secId}|${day}`;
          const list = sectionDaySubjects.get(key) ?? [];
          list.push({
            periodStart: pl.periodNumber,
            span,
            subjectId: pl.subjectIds[0],
            placementId: pl.id,
          });
          sectionDaySubjects.set(key, list);
        }
      }

      for (const tid of Array.from(new Set(pl.teacherIds))) {
        const teacher = teachers.get(tid);
        if (teacher) {
          if (
            teacher.allowedShiftIds.length > 0 &&
            !teacher.allowedShiftIds.includes(pl.shiftId)
          ) {
            hard.push({
              severity: 'HARD',
              code: 'TEACHER_SHIFT_NOT_ALLOWED',
              message: `Teacher '${teacher.name}' is not assigned to shift '${pl.shiftId}'.`,
              day,
              periodNumber: pl.periodNumber,
              placementIds: [pl.id],
              entityIds: [tid],
            });
          }
          if (!isTeacherAvailableForWindow(teacher, day, window)) {
            hard.push({
              severity: 'HARD',
              code: 'TEACHER_UNAVAILABLE',
              message: `Teacher '${teacher.name}' is unavailable on ${day} during Period ${pl.periodNumber}.`,
              day,
              periodNumber: pl.periodNumber,
              placementIds: [pl.id],
              entityIds: [tid],
            });
          }
        }
        const tdKey = `${tid}|${day}`;
        const ivList = teacherDayIntervals.get(tdKey) ?? [];
        ivList.push({
          placementId: pl.id,
          startMin: window[0],
          endMin: window[1],
          shiftId: pl.shiftId,
          periodStart: pl.periodNumber,
          span,
        });
        teacherDayIntervals.set(tdKey, ivList);
        teacherDayPeriods.set(tdKey, (teacherDayPeriods.get(tdKey) ?? 0) + span);
        teacherWeekPeriods.set(tid, (teacherWeekPeriods.get(tid) ?? 0) + span);
      }

      for (const rid of pl.resourceIds ?? []) {
        const rKey = `${rid}|${day}`;
        const ivList = resourceDayIntervals.get(rKey) ?? [];
        ivList.push({ placementId: pl.id, startMin: window[0], endMin: window[1] });
        resourceDayIntervals.set(rKey, ivList);
      }
    }
  }

  // 2. Section clashes
  const reportedSec = new Set<string>();
  for (const [key, pids] of sectionDayPeriod.entries()) {
    if (pids.length > 1) {
      const [secId, day, pStr] = key.split('|');
      const uniqueIds = Array.from(new Set(pids)).sort();
      const dedupKey = `${secId}|${pStr}|${uniqueIds.join(',')}`;
      if (reportedSec.has(dedupKey)) continue;
      reportedSec.add(dedupKey);
      hard.push({
        severity: 'HARD',
        code: 'SECTION_CLASH',
        message: `Section '${sections.get(secId)?.name ?? secId}' has overlapping lessons at Period ${pStr} on ${day}.`,
        day: day as DayOfWeek,
        periodNumber: Number(pStr),
        placementIds: uniqueIds,
        entityIds: [secId],
      });
    }
  }

  // 3. Teacher clashes (per day, same shift & cross-shift overlaps)
  const reportedTeacher = new Set<string>();
  for (const [key, ivs] of teacherDayIntervals.entries()) {
    const [tid, day] = key.split('|');
    const tName = teachers.get(tid)?.name ?? tid;
    for (let i = 0; i < ivs.length; i += 1) {
      for (let j = i + 1; j < ivs.length; j += 1) {
        if (
          intervalsOverlap(
            [ivs[i].startMin, ivs[i].endMin],
            [ivs[j].startMin, ivs[j].endMin],
          )
        ) {
          const ids = [ivs[i].placementId, ivs[j].placementId].sort();
          const dKey = `${tid}|${ids.join(',')}`;
          if (reportedTeacher.has(dKey)) continue;
          reportedTeacher.add(dKey);
          hard.push({
            severity: 'HARD',
            code: 'TEACHER_CLASH',
            message: `Teacher '${tName}' is double-booked on ${day}.`,
            day: day as DayOfWeek,
            periodNumber: ivs[i].periodStart,
            placementIds: Array.from(new Set(ids)),
            entityIds: [tid],
          });
        }
      }
    }
  }

  // 4. Resource capacity clashes
  const reportedRes = new Set<string>();
  for (const [key, ivs] of resourceDayIntervals.entries()) {
    const [rid, day] = key.split('|');
    const res = resources.get(rid);
    const cap = res?.capacity ?? 1;
    const events: Array<{ t: number; delta: number; pid: string }> = [];
    for (const iv of ivs) {
      events.push({ t: iv.startMin, delta: 1, pid: iv.placementId });
      events.push({ t: iv.endMin, delta: -1, pid: iv.placementId });
    }
    events.sort((a, b) => a.t - b.t || a.delta - b.delta);
    const active: string[] = [];
    for (const ev of events) {
      if (ev.delta === 1) {
        active.push(ev.pid);
        if (active.length > cap) {
          const ids = Array.from(new Set(active)).sort();
          const rKey = `${rid}|${ids.join(',')}`;
          if (!reportedRes.has(rKey)) {
            reportedRes.add(rKey);
            hard.push({
              severity: 'HARD',
              code: 'RESOURCE_CAPACITY_EXCEEDED',
              message: `Resource '${res?.name ?? rid}' capacity (${cap}) exceeded on ${day}.`,
              day: day as DayOfWeek,
              placementIds: ids,
              entityIds: [rid],
            });
          }
        }
      } else {
        const idx = active.indexOf(ev.pid);
        if (idx >= 0) active.splice(idx, 1);
      }
    }
  }

  // 5. Teacher daily & weekly limits
  for (const [key, total] of teacherDayPeriods.entries()) {
    const [tid, day] = key.split('|');
    const t = teachers.get(tid);
    if (!t) continue;
    if (total > t.maxPeriodsPerDay) {
      hard.push({
        severity: 'HARD',
        code: 'TEACHER_DAILY_LIMIT_EXCEEDED',
        message: `Teacher '${t.name}' has ${total} periods on ${day}, exceeding daily limit of ${t.maxPeriodsPerDay}.`,
        day: day as DayOfWeek,
        placementIds: [],
        entityIds: [tid],
      });
    }
  }
  for (const [tid, total] of teacherWeekPeriods.entries()) {
    const t = teachers.get(tid);
    if (!t) continue;
    if (total > t.maxPeriodsPerWeek) {
      hard.push({
        severity: 'HARD',
        code: 'TEACHER_WEEKLY_LIMIT_EXCEEDED',
        message: `Teacher '${t.name}' has ${total} effective periods/week, exceeding weekly limit of ${t.maxPeriodsPerWeek}.`,
        placementIds: [],
        entityIds: [tid],
      });
    }
  }

  // 6. Soft: Teacher max consecutive periods (break-aware)
  const reportedTConsec = new Set<string>();
  for (const [key, ivs] of teacherDayIntervals.entries()) {
    const [tid, day] = key.split('|');
    const t = teachers.get(tid);
    if (!t) continue;
    const byShift = new Map<string, Set<number>>();
    for (const iv of ivs) {
      const pset = byShift.get(iv.shiftId) ?? new Set<number>();
      for (let p = iv.periodStart; p < iv.periodStart + iv.span; p += 1) pset.add(p);
      byShift.set(iv.shiftId, pset);
    }
    for (const [shId, pset] of byShift.entries()) {
      const sh = shifts.get(shId);
      if (!sh) continue;
      const pmap = getPeriodSlotsByNumber(sh);
      const sorted = Array.from(pset).sort((a, b) => a - b);
      let run = 1;
      let maxRun = sorted.length > 0 ? 1 : 0;
      for (let i = 1; i < sorted.length; i += 1) {
        const prevPos = pmap.get(sorted[i - 1])?.pos ?? -99;
        const currPos = pmap.get(sorted[i])?.pos ?? -99;
        if (sorted[i] === sorted[i - 1] + 1 && currPos === prevPos + 1) {
          run += 1;
          maxRun = Math.max(maxRun, run);
        } else {
          run = 1;
        }
      }
      if (maxRun > t.maxConsecutivePeriods && !reportedTConsec.has(`${tid}|${day}`)) {
        reportedTConsec.add(`${tid}|${day}`);
        soft.push({
          severity: 'SOFT',
          code: 'TEACHER_MAX_CONSECUTIVE_EXCEEDED',
          message: `Teacher '${t.name}' teaches ${maxRun} consecutive periods without a break on ${day} (max: ${t.maxConsecutivePeriods}).`,
          day: day as DayOfWeek,
          placementIds: [],
          entityIds: [tid],
        });
      }
    }
  }

  // 7. Soft: Same non-lab theory subject back-to-back in a half-day
  const reportedSubConsec = new Set<string>();
  for (const [key, items] of sectionDaySubjects.entries()) {
    const [secId, day] = key.split('|');
    const sec = sections.get(secId);
    const sh = sec ? shifts.get(sec.shiftId) : undefined;
    const pmap = sh ? getPeriodSlotsByNumber(sh) : null;
    const bySubj = new Map<string, typeof items>();
    for (const it of items) {
      const list = bySubj.get(it.subjectId) ?? [];
      list.push(it);
      bySubj.set(it.subjectId, list);
    }
    for (const [subjId, occs] of bySubj.entries()) {
      const subj = subjects.get(subjId);
      if (subj && (subj.category === 'LAB' || subj.defaultBlockSize > 1)) continue;
      if (occs.length > 1) {
        const sorted = [...occs].sort((a, b) => a.periodStart - b.periodStart);
        for (let i = 0; i < sorted.length - 1; i += 1) {
          const endP = sorted[i].periodStart + sorted[i].span - 1;
          const nextP = sorted[i + 1].periodStart;
          if (nextP === endP + 1) {
            const posA = pmap?.get(endP)?.pos ?? -99;
            const posB = pmap?.get(nextP)?.pos ?? -99;
            if (!pmap || posB === posA + 1) {
              const sKey = `${secId}|${subjId}|${sorted[i].periodStart}`;
              if (!reportedSubConsec.has(sKey)) {
                reportedSubConsec.add(sKey);
                soft.push({
                  severity: 'SOFT',
                  code: 'SAME_SUBJECT_CONSECUTIVE',
                  message: `Section '${sec?.name ?? secId}' has back-to-back '${subj?.name ?? subjId}' periods on ${day}.`,
                  day: day as DayOfWeek,
                  periodNumber: sorted[i].periodStart,
                  placementIds: [sorted[i].placementId, sorted[i + 1].placementId],
                  entityIds: [secId, subjId],
                });
              }
              break;
            }
          }
        }
      }
    }
  }

  // 8. Hard: Synchronized stream blocks (`streamSyncGroupId`) must stay in the same period row
  const streamSyncPeriods = new Map<
    string,
    Array<{ period: number; placementId: string; sectionIds: string[] }>
  >();
  for (const pl of placements) {
    const ssg =
      pl.streamSyncGroupId ??
      (pl.requirementId ? reqById.get(pl.requirementId)?.streamSyncGroupId : undefined);
    if (!ssg) continue;
    const list = streamSyncPeriods.get(ssg) ?? [];
    list.push({ period: pl.periodNumber, placementId: pl.id, sectionIds: pl.sectionIds });
    streamSyncPeriods.set(ssg, list);
  }

  for (const entries of streamSyncPeriods.values()) {
    const distinctPeriods = Array.from(new Set(entries.map((e) => e.period))).sort((a, b) => a - b);
    if (distinctPeriods.length > 1) {
      const allSecs = Array.from(new Set(entries.flatMap((e) => e.sectionIds)));
      const secNames = allSecs.map((sid) => sections.get(sid)?.name ?? sid);
      hard.push({
        severity: 'HARD',
        code: 'STREAM_SYNC_MISALIGNED',
        message: `Synchronized stream block across ${secNames.join(', ')} is split across different periods (${distinctPeriods.map((p) => `Period ${p}`).join(', ')}). Keep stream subjects in the same period row.`,
        periodNumber: distinctPeriods[0],
        placementIds: entries.map((e) => e.placementId),
        entityIds: allSecs,
      });
    }
  }

  return { hardViolations: hard, softWarnings: soft };
}
