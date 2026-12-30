import ExcelJS from 'exceljs';
import type { DayOfWeek, MasterPlacement, Shift, TimetableInput } from '../types/timetable';
import { DAY_LABELS, formatDayList, formatMinutes } from '../presets/boardPresets';
import { DAY_ORDER, getEffectiveDays, getShiftActivePeriods } from '../engine/validator';

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function sanitizeSheetName(raw: string, used: Set<string>): string {
  const cleaned = raw.replace(/[\\/?*[\]:]/g, '').trim().slice(0, 28) || 'Sheet';
  let name = cleaned;
  let i = 2;
  while (used.has(name)) {
    name = `${cleaned.slice(0, 25)}_${i++}`;
  }
  used.add(name);
  return name;
}

function hexToArgb(hex: string | undefined): string {
  if (!hex || !hex.startsWith('#') || hex.length !== 7) return 'FFF8FAFC';
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const blend = (c: number) => Math.round(255 - (255 - c) * 0.45);
  return `FF${blend(r).toString(16).padStart(2, '0')}${blend(g).toString(16).padStart(2, '0')}${blend(b).toString(16).padStart(2, '0')}`.toUpperCase();
}

function buildShiftCells(
  input: TimetableInput,
  placements: MasterPlacement[],
  shift: Shift,
): Map<string, Array<{ days: DayOfWeek[]; label: string; color: string }>> {
  const subjById = Object.fromEntries(input.subjects.map((s) => [s.id, s]));
  const teacherById = Object.fromEntries(input.teachers.map((t) => [t.id, t]));
  const map = new Map<string, Array<{ days: DayOfWeek[]; label: string; color: string }>>();

  for (const pl of placements) {
    if (pl.shiftId !== shift.id) continue;
    const eff = getEffectiveDays(shift, input.workingDays, pl.days, pl.periodNumber, pl.blockSpan);
    if (eff.length === 0) continue;

    let label = '';
    let color = '#EBF0F7';
    if (pl.electiveGroupId) {
      const eg = input.electiveGroups.find((g) => g.id === pl.electiveGroupId);
      const codes = pl.subjectIds.map((s) => subjById[s]?.shortCode || s).join('/');
      const tCodes = pl.teacherIds.map((t) => teacherById[t]?.shortCode || t).join('/');
      label =
        eg?.groupKind === 'COMMON_STREAM'
          ? `${codes} (${tCodes}) [Combined]`
          : `Elec ${codes} (${tCodes})`;
      color = '#E6F4F2';
    } else {
      const subj = subjById[pl.subjectIds[0]];
      const t = pl.teacherIds[0] ? teacherById[pl.teacherIds[0]] : undefined;
      label = `${subj?.shortCode || pl.subjectIds[0]}${pl.blockSpan > 1 ? ' [2P]' : ''} (${t?.shortCode || '-'})`;
      color = subj?.color || '#dbeafe';
    }

    for (const sid of pl.sectionIds) {
      for (let p = pl.periodNumber; p < pl.periodNumber + pl.blockSpan; p++) {
        const key = `${sid}__${p}`;
        const list = map.get(key) ?? [];
        list.push({ days: eff, label, color });
        map.set(key, list);
      }
    }
  }
  return map;
}

/**
 * Exports Light-Mode Excel workbook (.xlsx) with:
 * - One Master Grid worksheet per shift (frozen Slot/Time columns + printTitlesColumn = 'A:B'
 *   so the Period & Time columns repeat automatically when printed across pages!)
 * - Optional Teacher-Wise worksheets
 */
export async function exportMasterGridExcel(
  input: TimetableInput,
  placements: MasterPlacement[],
  includeTeachers = true,
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Slotify';
  wb.created = new Date();
  const usedNames = new Set<string>();
  const teacherById = Object.fromEntries(input.teachers.map((t) => [t.id, t]));
  const secById = Object.fromEntries(input.sections.map((s) => [s.id, s]));
  const subjById = Object.fromEntries(input.subjects.map((s) => [s.id, s]));
  const egById = Object.fromEntries(input.electiveGroups.map((g) => [g.id, g]));

  // 1. Shift Master Grid worksheets
  for (const shift of input.shifts) {
    const secs = input.sections.filter((s) => s.shiftId === shift.id);
    if (secs.length === 0) continue;

    const ws = wb.addWorksheet(sanitizeSheetName(`Master - ${shift.name}`, usedNames), {
      views: [{ state: 'frozen', xSplit: 2, ySplit: 5 }],
      pageSetup: {
        paperSize: 9, // A4
        orientation: 'landscape',
        fitToPage: true,
        fitToHeight: 1,
        fitToWidth: 0, // allow horizontal page spanning while repeating A:B!
        printTitlesColumn: 'A:B',
        printTitlesRow: '1:5',
      },
    });

    const hasHalfSat =
      input.workingDays.includes('SAT') &&
      shift.saturdayPeriods > 0 &&
      shift.saturdayPeriods < shift.weekdayPeriods;

    ws.addRow([`${input.schoolName} — ${shift.name} (Slotify Daily Master Grid)`]);
    ws.getRow(1).font = { bold: true, size: 13, color: { argb: 'FF0F172A' } };
    ws.addRow([
      `Board: ${input.boardPreset}`,
      `Academic Year: ${input.academicYear}`,
      hasHalfSat ? `Half-Day Saturday: P1–P${shift.saturdayPeriods}` : input.workingDays.join(', '),
    ]);
    ws.getRow(2).font = { size: 10, color: { argb: 'FF5B6475' } };
    ws.addRow([
      'Class Teacher (P1)',
      '',
      ...secs.map((s) => (s.classTeacherId ? teacherById[s.classTeacherId]?.shortCode || '-' : '-')),
    ]);
    ws.getRow(3).font = { size: 9, italic: true, color: { argb: 'FF1F3A5F' } };
    ws.addRow([]);

    const hdr = ws.addRow(['Period', 'Time', ...secs.map((s) => s.name)]);
    hdr.eachCell((cell) => {
      cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      };
    });

    const cellMap = buildShiftCells(input, placements, shift);

    for (const slot of shift.slots) {
      const timeStr = `${formatMinutes(slot.startMin)}–${formatMinutes(slot.endMin)}`;
      if (slot.kind !== 'PERIOD') {
        const r = ws.addRow([slot.label, timeStr, ...secs.map(() => slot.label.toUpperCase())]);
        r.eachCell((cell) => {
          cell.font = { bold: true, size: 9, color: { argb: 'FF475569' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F3F7' } };
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFE2E5EB' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E5EB' } },
            left: { style: 'thin', color: { argb: 'FFE2E5EB' } },
            right: { style: 'thin', color: { argb: 'FFE2E5EB' } },
          };
        });
        continue;
      }

      const pnum = slot.periodNumber ?? slot.index;
      const isSatP = hasHalfSat && pnum <= shift.saturdayPeriods;
      const activeDays = input.workingDays.filter(
        (d) => pnum <= getShiftActivePeriods(shift, d, input.workingDays),
      );

      const vals: string[] = [isSatP ? `${slot.label} [Sat]` : slot.label, timeStr];
      const colors: string[] = [isSatP ? 'FFE6F4F2' : 'FFF8FAFC', isSatP ? 'FFE6F4F2' : 'FFF8FAFC'];

      for (const sec of secs) {
        const slices = cellMap.get(`${sec.id}__${pnum}`) ?? [];
        if (slices.length === 0) {
          vals.push('Free');
          colors.push('FFFEF7EC');
          continue;
        }
        const covered = new Set<DayOfWeek>();
        for (const sl of slices) for (const d of sl.days) covered.add(d);
        const missing = activeDays.filter((d) => !covered.has(d));

        if (slices.length === 1 && missing.length === 0) {
          vals.push(slices[0].label);
          colors.push(hexToArgb(slices[0].color));
        } else {
          const ordered = [...slices].sort(
            (a, b) => (DAY_ORDER[a.days[0]] ?? 99) - (DAY_ORDER[b.days[0]] ?? 99),
          );
          const lines = ordered.map((sl) => `${sl.label} (${formatDayList(sl.days)})`);
          if (missing.length > 0) lines.push(`Free (${formatDayList(missing)})`);
          vals.push(lines.join('\n'));
          colors.push(hexToArgb(ordered[0].color));
        }
      }

      const row = ws.addRow(vals);
      row.height = 30;
      row.eachCell((cell, colNumber) => {
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.font = {
          size: colNumber <= 2 ? 9 : 8.5,
          bold: colNumber === 1,
          color: { argb: vals[colNumber - 1] === 'Free' ? 'FFB45309' : 'FF0F172A' },
        };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: colors[colNumber - 1] || 'FFFFFFFF' },
        };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        };
      });
    }

    ws.getColumn(1).width = 16;
    ws.getColumn(2).width = 14;
    for (let c = 3; c <= secs.length + 2; c++) {
      ws.getColumn(c).width = 20;
    }
  }

  // 2. Teacher Summary & Individual Schedules sheet
  if (includeTeachers && input.teachers.length > 0) {
    const ws = wb.addWorksheet(sanitizeSheetName('Teachers Summary', usedNames), {
      views: [{ state: 'frozen', xSplit: 2, ySplit: 4 }],
      pageSetup: {
        paperSize: 9,
        orientation: 'landscape',
        printTitlesColumn: 'A:B',
        printTitlesRow: '1:4',
      },
    });
    ws.addRow([`${input.schoolName} — Teacher-Wise Schedule Summary (Slotify)`]);
    ws.getRow(1).font = { bold: true, size: 12, color: { argb: 'FF0F172A' } };
    ws.addRow([]);
    const hdr = ws.addRow([
      'Teacher',
      'Shift / Period',
      'Time',
      ...input.workingDays.map((d) => DAY_LABELS[d]),
    ]);
    hdr.eachCell((cell) => {
      cell.font = { bold: true, size: 9.5, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    });

    for (const t of input.teachers) {
      const shiftsUsed = input.shifts.filter(
        (sh) => t.allowedShiftIds.length === 0 || t.allowedShiftIds.includes(sh.id),
      );
      const tMap = new Map<string, string>();
      for (const pl of placements) {
        if (!pl.teacherIds.includes(t.id)) continue;
        const sh = input.shifts.find((s) => s.id === pl.shiftId);
        if (!sh) continue;
        const eff = getEffectiveDays(sh, input.workingDays, pl.days, pl.periodNumber, pl.blockSpan);
        let lbl = '';
        if (pl.electiveGroupId) {
          const eg = egById[pl.electiveGroupId];
          const opt = eg?.options.find((o) => o.teacherId === t.id);
          lbl = `${pl.sectionIds.map((sid) => secById[sid]?.name || sid).join('/')} ${opt ? subjById[opt.subjectId]?.shortCode : 'Elec'}`;
        } else {
          lbl = `${secById[pl.sectionIds[0]]?.name || pl.sectionIds[0]} ${subjById[pl.subjectIds[0]]?.shortCode || pl.subjectIds[0]}${pl.blockSpan > 1 ? ' [2P]' : ''}`;
        }
        for (const d of eff) {
          for (let p = pl.periodNumber; p < pl.periodNumber + pl.blockSpan; p++) {
            tMap.set(`${pl.shiftId}__${p}__${d}`, lbl);
          }
        }
      }

      for (const sh of shiftsUsed) {
        for (const slot of sh.slots) {
          if (slot.kind !== 'PERIOD') continue;
          const pnum = slot.periodNumber ?? slot.index;
          const row = ws.addRow([
            `${t.name} (${t.shortCode})`,
            shiftsUsed.length > 1 ? `${sh.name.split(' ')[0]} · ${slot.label}` : slot.label,
            `${formatMinutes(slot.startMin)}–${formatMinutes(slot.endMin)}`,
            ...input.workingDays.map((d) =>
              pnum > getShiftActivePeriods(sh, d, input.workingDays)
                ? '-'
                : tMap.get(`${sh.id}__${pnum}__${d}`) || 'Free',
            ),
          ]);
          row.font = { size: 9, color: { argb: 'FF0F172A' } };
        }
      }
    }
    ws.getColumn(1).width = 26;
    ws.getColumn(2).width = 18;
    ws.getColumn(3).width = 14;
    for (let c = 4; c <= input.workingDays.length + 3; c++) ws.getColumn(c).width = 18;
  }

  const buffer = await wb.xlsx.writeBuffer();
  const safeName = (input.schoolName || 'slotify').replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  triggerBlobDownload(
    new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    `${safeName}_slotify_timetable.xlsx`,
  );
}

function escapeCsv(v: string): string {
  if (v.includes(',') || v.includes('"') || v.includes('\n')) {
    return `"${v.replace(/"/g, '""')}"`;
  }
  return v;
}

export function exportShiftMasterGridCsv(
  input: TimetableInput,
  placements: MasterPlacement[],
  shiftId: string,
): void {
  const shift = input.shifts.find((s) => s.id === shiftId);
  if (!shift) return;
  const secs = input.sections.filter((s) => s.shiftId === shift.id);
  const teacherById = Object.fromEntries(input.teachers.map((t) => [t.id, t]));
  const cellMap = buildShiftCells(input, placements, shift);
  const hasHalfSat =
    input.workingDays.includes('SAT') &&
    shift.saturdayPeriods > 0 &&
    shift.saturdayPeriods < shift.weekdayPeriods;

  const rows: string[][] = [
    ['Slotify Daily Master Grid', input.schoolName, input.boardPreset, input.academicYear],
    ['Shift', shift.name, hasHalfSat ? `Half-Day Saturday: P1-P${shift.saturdayPeriods}` : 'Standard'],
    [
      'Class Teacher (P1)',
      '',
      ...secs.map((s) => (s.classTeacherId ? teacherById[s.classTeacherId]?.shortCode || '-' : '-')),
    ],
    [],
    ['Slot', 'Time', ...secs.map((s) => s.name)],
  ];

  for (const slot of shift.slots) {
    const timeStr = `${formatMinutes(slot.startMin)}-${formatMinutes(slot.endMin)}`;
    if (slot.kind !== 'PERIOD') {
      rows.push([slot.label, timeStr, ...secs.map(() => slot.label.toUpperCase())]);
      continue;
    }
    const pnum = slot.periodNumber ?? slot.index;
    const isSatP = hasHalfSat && pnum <= shift.saturdayPeriods;
    const activeDays = input.workingDays.filter(
      (d) => pnum <= getShiftActivePeriods(shift, d, input.workingDays),
    );
    const line: string[] = [isSatP ? `${slot.label} [Sat]` : slot.label, timeStr];
    for (const sec of secs) {
      const slices = cellMap.get(`${sec.id}__${pnum}`) ?? [];
      if (slices.length === 0) {
        line.push('Free');
        continue;
      }
      const covered = new Set<DayOfWeek>();
      for (const sl of slices) for (const d of sl.days) covered.add(d);
      const missing = activeDays.filter((d) => !covered.has(d));
      if (slices.length === 1 && missing.length === 0) {
        line.push(slices[0].label);
      } else {
        const ordered = [...slices].sort(
          (a, b) => (DAY_ORDER[a.days[0]] ?? 99) - (DAY_ORDER[b.days[0]] ?? 99),
        );
        const parts = ordered.map((sl) => `${sl.label} (${formatDayList(sl.days)})`);
        if (missing.length > 0) parts.push(`Free (${formatDayList(missing)})`);
        line.push(parts.join(' / '));
      }
    }
    rows.push(line);
  }

  const csv = rows.map((r) => r.map(escapeCsv).join(',')).join('\r\n');
  const safeName = `${input.schoolName}_${shift.name}`.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), `${safeName}_master.csv`);
}

export function exportTeacherDailyCsv(
  input: TimetableInput,
  placements: MasterPlacement[],
  teacherId: string,
): void {
  const teacher = input.teachers.find((t) => t.id === teacherId);
  if (!teacher) return;
  const secById = Object.fromEntries(input.sections.map((s) => [s.id, s]));
  const subjById = Object.fromEntries(input.subjects.map((s) => [s.id, s]));
  const egById = Object.fromEntries(input.electiveGroups.map((g) => [g.id, g]));
  const shiftsUsed = input.shifts.filter(
    (sh) => teacher.allowedShiftIds.length === 0 || teacher.allowedShiftIds.includes(sh.id),
  );

  const cellMap = new Map<string, string>();
  const dayTotals: Record<string, number> = {};
  let weeklyTotal = 0;

  for (const pl of placements) {
    if (!pl.teacherIds.includes(teacherId)) continue;
    const sh = input.shifts.find((s) => s.id === pl.shiftId);
    if (!sh) continue;
    const eff = getEffectiveDays(sh, input.workingDays, pl.days, pl.periodNumber, pl.blockSpan);
    let lbl = '';
    if (pl.electiveGroupId) {
      const eg = egById[pl.electiveGroupId];
      const opt = eg?.options.find((o) => o.teacherId === teacherId);
      lbl = `${pl.sectionIds.map((sid) => secById[sid]?.name || sid).join('/')} - ${opt ? subjById[opt.subjectId]?.name : 'Elective'}`;
    } else {
      lbl = `${secById[pl.sectionIds[0]]?.name || pl.sectionIds[0]} - ${subjById[pl.subjectIds[0]]?.name || pl.subjectIds[0]}${pl.blockSpan > 1 ? ' [2P]' : ''}`;
    }
    for (const d of eff) {
      dayTotals[d] = (dayTotals[d] || 0) + pl.blockSpan;
      weeklyTotal += pl.blockSpan;
      for (let p = pl.periodNumber; p < pl.periodNumber + pl.blockSpan; p++) {
        cellMap.set(`${pl.shiftId}__${p}__${d}`, lbl);
      }
    }
  }

  const rows: string[][] = [
    ['Slotify Teacher Timetable', input.schoolName, input.academicYear],
    ['Teacher', `${teacher.name} (${teacher.shortCode})`, 'Weekly Load', `${weeklyTotal}/${teacher.maxPeriodsPerWeek}`],
    [],
    ['Shift', 'Slot', 'Time', ...input.workingDays.map((d) => DAY_LABELS[d])],
  ];
  for (const sh of shiftsUsed) {
    for (const slot of sh.slots) {
      if (slot.kind !== 'PERIOD') continue;
      const pnum = slot.periodNumber ?? slot.index;
      rows.push([
        sh.name,
        slot.label,
        `${formatMinutes(slot.startMin)}-${formatMinutes(slot.endMin)}`,
        ...input.workingDays.map((d) =>
          pnum > getShiftActivePeriods(sh, d, input.workingDays)
            ? '-'
            : cellMap.get(`${sh.id}__${pnum}__${d}`) || 'Free',
        ),
      ]);
    }
  }
  rows.push([]);
  rows.push(['Daily Total', '', '', ...input.workingDays.map((d) => String(dayTotals[d] || 0))]);

  const csv = rows.map((r) => r.map(escapeCsv).join(',')).join('\r\n');
  const safeName = teacher.name.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  triggerBlobDownload(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), `slotify_${safeName}.csv`);
}
