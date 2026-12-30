import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import type {
  DayOfWeek,
  MasterPlacement,
  Shift,
  TimetableInput,
} from '../types/timetable.ts';
import { DAY_LABELS, formatDayList, formatMinutes } from '../presets/boardPresets.ts';
import { DAY_ORDER, getEffectiveDays, getShiftActivePeriods } from '../engine/validator.ts';

export type PdfColorMode = 'color' | 'bw';

export interface PdfExportOptions {
  colorMode: PdfColorMode;
  logoDataUrl?: string | null;
}

/**
 * A4 Landscape geometry (in PDF points; 1 mm = 2.83465 pt):
 * - Page size: 841.89 x 595.28 pt
 * - Margins: [26, 26, 26, 28] (~9.2 mm sides/top, ~9.9 mm bottom for footer; within 8-10 mm)
 * - Usable width:  789.89 pt
 * - Usable height: 541.28 pt (Header ~42 pt -> ~499 pt available for table)
 */
const PAGE_MARGINS: [number, number, number, number] = [26, 26, 26, 28];
const TARGET_TABLE_TOTAL_HEIGHT = 486; // Fills page cleanly without spilling onto a stray page
const MAX_CLASSES_PER_PAGE = 7;

/**
 * Splits items evenly across pages so the last page is never nearly empty.
 * Examples (maxPerPage = 7):
 * - 4  -> [4]
 * - 8  -> [4, 4]
 * - 12 -> [6, 6]
 * - 18 -> [6, 6, 6]
 * - 30 -> [6, 6, 6, 6, 6]
 */
export function splitEvenly<T>(items: T[], maxPerPage: number): T[][] {
  if (items.length === 0) return [];
  const totalPages = Math.ceil(items.length / maxPerPage);
  const baseSize = Math.floor(items.length / totalPages);
  const remainder = items.length % totalPages;
  const chunks: T[][] = [];
  let cursor = 0;
  for (let i = 0; i < totalPages; i++) {
    const size = baseSize + (i < remainder ? 1 : 0);
    chunks.push(items.slice(cursor, cursor + size));
    cursor += size;
  }
  return chunks;
}

function softPastelFill(hex: string | undefined): string {
  if (!hex || !hex.startsWith('#') || hex.length !== 7) return '#F8FAFC';
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const blend = (c: number) => Math.round(255 - (255 - c) * 0.42);
  return `#${blend(r).toString(16).padStart(2, '0')}${blend(g).toString(16).padStart(2, '0')}${blend(b).toString(16).padStart(2, '0')}`;
}

function buildSchoolHeader(
  input: TimetableInput,
  subtitle: string,
  logoDataUrl?: string | null,
) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cols: any[] = [];
  if (logoDataUrl) {
    cols.push({ image: logoDataUrl, width: 32, margin: [0, 0, 8, 0] });
  }
  cols.push({
    width: '*',
    stack: [
      {
        text: input.schoolName || 'School Timetable',
        fontSize: 13.5,
        bold: true,
        color: '#0F172A',
      },
      {
        text: `${subtitle}  •  ${input.boardPreset}  •  Academic Year ${input.academicYear}`,
        fontSize: 8.5,
        color: '#475569',
        margin: [0, 2, 0, 0],
      },
    ],
  });
  cols.push({
    width: 'auto',
    text: 'Slotify',
    fontSize: 9.5,
    bold: true,
    color: '#1F3A5F',
    alignment: 'right',
    margin: [0, 2, 0, 0],
  });
  return { columns: cols, margin: [0, 0, 0, 8] as [number, number, number, number] };
}

interface CellSlice {
  days: DayOfWeek[];
  subjectLine: string;
  teacherLine: string;
  compactLabel: string;
  color: string;
}

function buildShiftCellMap(
  input: TimetableInput,
  placements: MasterPlacement[],
  shift: Shift,
): Map<string, CellSlice[]> {
  const subjById = Object.fromEntries(input.subjects.map((s) => [s.id, s]));
  const teacherById = Object.fromEntries(input.teachers.map((t) => [t.id, t]));
  const map = new Map<string, CellSlice[]>();

  for (const pl of placements) {
    if (pl.shiftId !== shift.id) continue;
    const eff = getEffectiveDays(shift, input.workingDays, pl.days, pl.periodNumber, pl.blockSpan);
    if (eff.length === 0) continue;

    let subjectLine = '';
    let teacherLine = '';
    let compactLabel = '';
    let color = '#EBF0F7';

    if (pl.electiveGroupId) {
      const eg = input.electiveGroups.find((g) => g.id === pl.electiveGroupId);
      const codes = pl.subjectIds.map((s) => subjById[s]?.shortCode || s).join('/');
      const tCodes = pl.teacherIds.map((t) => teacherById[t]?.shortCode || t).join('/');
      subjectLine = eg?.groupKind === 'COMMON_STREAM' ? `${codes} [All]` : `Elec ${codes}`;
      teacherLine = tCodes;
      compactLabel = `${codes} (${tCodes})`;
      color = '#CCFBF1';
    } else {
      const subj = subjById[pl.subjectIds[0]];
      const t = pl.teacherIds[0] ? teacherById[pl.teacherIds[0]] : undefined;
      const code = subj?.shortCode || pl.subjectIds[0];
      const tCode = t?.shortCode || '-';
      subjectLine = `${code}${pl.blockSpan > 1 ? ' [2P]' : ''}`;
      teacherLine = t?.isGuest ? `${tCode} (Guest)` : tCode;
      compactLabel = `${subjectLine} (${tCode})`;
      color = subj?.color || '#dbeafe';
    }

    for (const sid of pl.sectionIds) {
      for (let p = pl.periodNumber; p < pl.periodNumber + pl.blockSpan; p++) {
        const key = `${sid}__${p}`;
        const list = map.get(key) ?? [];
        list.push({ days: eff, subjectLine, teacherLine, compactLabel, color });
        map.set(key, list);
      }
    }
  }
  return map;
}

/**
 * Computes text scale for the number of classes on a page.
 * Strictly guarantees NO font size is ever below 8pt.
 */
function getScaleForClassCount(count: number) {
  if (count <= 4) {
    return {
      header: 10.5,
      headerSub: 8.5,
      periodLabel: 9.5,
      time: 8.5,
      cellMain: 10.5,
      cellSub: 9,
      splitText: 8.5,
      lunch: 10.5,
      breakText: 9,
      padX: 6,
      padY: 4,
    };
  }
  if (count <= 6) {
    return {
      header: 9.5,
      headerSub: 8,
      periodLabel: 9,
      time: 8,
      cellMain: 9.5,
      cellSub: 8.5,
      splitText: 8,
      lunch: 10,
      breakText: 8.5,
      padX: 5,
      padY: 3.5,
    };
  }
  return {
    header: 9,
    headerSub: 8,
    periodLabel: 8.5,
    time: 8,
    cellMain: 9,
    cellSub: 8,
    splitText: 8,
    lunch: 9.5,
    breakText: 8.5,
    padX: 4,
    padY: 3,
  };
}

/**
 * Computes top margin to visually center multi-line content inside a stretched cell height.
 */
function vCenterMargin(rowInnerHeight: number, estimatedContentHeight: number): [number, number, number, number] {
  const extra = Math.max(0, (rowInnerHeight - estimatedContentHeight) / 2);
  return [0, Math.round(extra * 10) / 10, 0, 0];
}

/**
 * Builds an A4 Landscape, full-page Light-Mode Master Grid PDF document definition.
 * - One shift per page set
 * - Evenly splits classes across pages repeating the Period/Time column & school header
 * - Stretches column widths and row heights to fill the full page with no large blank areas
 * - Text scales to class count and is never below 8pt
 */
export function buildMasterGridDocDef(
  input: TimetableInput,
  placements: MasterPlacement[],
  shiftIds: string[],
  opts: PdfExportOptions,
): TDocumentDefinitions {
  const teacherById = Object.fromEntries(input.teachers.map((t) => [t.id, t]));
  const isColor = opts.colorMode === 'color';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const content: any[] = [];
  let pageAdded = false;

  for (const shiftId of shiftIds) {
    const shift = input.shifts.find((s) => s.id === shiftId);
    if (!shift) continue;
    const shiftSections = input.sections.filter((s) => s.shiftId === shift.id);
    if (shiftSections.length === 0) continue;

    const cellMap = buildShiftCellMap(input, placements, shift);
    const hasHalfSat =
      input.workingDays.includes('SAT') &&
      shift.saturdayPeriods > 0 &&
      shift.saturdayPeriods < shift.weekdayPeriods;
    const satNote = hasHalfSat
      ? `Half-Day Saturday: P1–P${shift.saturdayPeriods}`
      : input.workingDays.includes('SAT')
        ? 'Mon–Sat'
        : 'Mon–Fri';

    const chunks = splitEvenly(shiftSections, MAX_CLASSES_PER_PAGE);

    chunks.forEach((chunkSecs, chunkIdx) => {
      if (pageAdded) {
        content.push({ text: '', pageBreak: 'before' });
      }
      pageAdded = true;

      const scale = getScaleForClassCount(chunkSecs.length);
      const pageLabel = chunks.length > 1 ? ` (Page ${chunkIdx + 1} of ${chunks.length})` : '';

      content.push(
        buildSchoolHeader(
          input,
          `${shift.name} — Master Grid${pageLabel}  •  ${satNote}`,
          opts.logoDataUrl,
        ),
      );

      // Dynamically stretch row heights to fill full page height without overflow
      const totalRows = 1 + shift.slots.length;
      const nonPeriodCount = shift.slots.filter((s) => s.kind !== 'PERIOD').length;
      const periodCount = Math.max(1, shift.slots.length - nonPeriodCount);
      const totalPadAndBorder = totalRows * (2 * scale.padY + 0.6) + 0.6;
      const availableInnerHeight = Math.max(240, TARGET_TABLE_TOTAL_HEIGHT - totalPadAndBorder);

      const headerInnerH = 26;
      const lunchInnerH = 22;
      const breakInnerH = 18;
      let nonPeriodHeightSum = 0;
      for (const sl of shift.slots) {
        if (sl.kind === 'LUNCH') nonPeriodHeightSum += lunchInnerH;
        else if (sl.kind !== 'PERIOD') nonPeriodHeightSum += breakInnerH;
      }
      const periodInnerH = Math.max(
        26,
        Math.floor(((availableInnerHeight - headerInnerH - nonPeriodHeightSum) / periodCount) * 10) / 10,
      );

      const rowHeights: number[] = [headerInnerH];

      const headerRow = [
        {
          text: 'Period / Time',
          bold: true,
          fontSize: scale.header,
          color: '#FFFFFF',
          fillColor: '#1F3A5F',
          margin: vCenterMargin(headerInnerH, scale.header * 1.2),
        },
        ...chunkSecs.map((sec) => {
          const ctCode = sec.classTeacherId ? teacherById[sec.classTeacherId]?.shortCode : null;
          const subLine = sec.streamName ? sec.streamName : ctCode ? `CT: ${ctCode}` : '';
          return {
            stack: [
              { text: sec.name, bold: true, fontSize: scale.header, color: '#FFFFFF' },
              ...(subLine
                ? [
                    {
                      text: subLine,
                      fontSize: scale.headerSub,
                      color: '#E2E8F0',
                      margin: [0, 1, 0, 0],
                    },
                  ]
                : []),
            ],
            alignment: 'center',
            fillColor: '#1F3A5F',
            margin: vCenterMargin(
              headerInnerH,
              subLine ? scale.header * 1.15 + scale.headerSub * 1.15 + 1 : scale.header * 1.2,
            ),
          };
        }),
      ];

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const body: any[][] = [headerRow];

      for (const slot of shift.slots) {
        const timeStr = `${formatMinutes(slot.startMin)}–${formatMinutes(slot.endMin)}`;

        if (slot.kind === 'LUNCH') {
          rowHeights.push(lunchInnerH);
          const lunchFill = isColor ? '#F6E5D1' : '#F1F5F9';
          const lunchInk = isColor ? '#2D1E10' : '#0F172A';
          body.push([
            {
              stack: [
                { text: slot.label, bold: true, fontSize: scale.periodLabel, color: lunchInk },
                { text: timeStr, fontSize: scale.time, color: lunchInk },
              ],
              fillColor: lunchFill,
              margin: vCenterMargin(lunchInnerH, scale.periodLabel + scale.time + 2),
            },
            {
              text: `${slot.label.toUpperCase()}  (${timeStr})`,
              colSpan: chunkSecs.length,
              alignment: 'center',
              bold: true,
              fontSize: scale.lunch,
              color: lunchInk,
              fillColor: lunchFill,
              margin: vCenterMargin(lunchInnerH, scale.lunch * 1.2),
            },
            ...Array.from({ length: Math.max(0, chunkSecs.length - 1) }, () => ({})),
          ]);
          continue;
        }

        if (slot.kind !== 'PERIOD') {
          rowHeights.push(breakInnerH);
          body.push([
            {
              stack: [
                { text: slot.label, bold: true, fontSize: scale.breakText, color: '#334155' },
                { text: timeStr, fontSize: scale.time, color: '#475569' },
              ],
              fillColor: '#F1F5F9',
              margin: vCenterMargin(breakInnerH, scale.breakText + scale.time + 1),
            },
            {
              text: `${slot.label.toUpperCase()}  (${timeStr})`,
              colSpan: chunkSecs.length,
              alignment: 'center',
              bold: true,
              fontSize: scale.breakText,
              color: '#334155',
              fillColor: '#F1F5F9',
              margin: vCenterMargin(breakInnerH, scale.breakText * 1.2),
            },
            ...Array.from({ length: Math.max(0, chunkSecs.length - 1) }, () => ({})),
          ]);
          continue;
        }

        rowHeights.push(periodInnerH);
        const pnum = slot.periodNumber ?? slot.index;
        const isSatP = hasHalfSat && pnum <= shift.saturdayPeriods;
        const activeDaysAtP = input.workingDays.filter(
          (d) => pnum <= getShiftActivePeriods(shift, d, input.workingDays),
        );

        const periodFill = isSatP && isColor ? '#E6F4F2' : '#F8FAFC';

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const row: any[] = [
          {
            stack: [
              {
                text: isSatP ? `${slot.label} [Sat]` : slot.label,
                bold: true,
                fontSize: scale.periodLabel,
                color: '#0F172A',
              },
              {
                text: timeStr,
                fontSize: scale.time,
                color: '#475569',
                margin: [0, 1.5, 0, 0],
              },
            ],
            fillColor: periodFill,
            margin: vCenterMargin(periodInnerH, scale.periodLabel * 1.2 + scale.time * 1.2 + 2),
          },
        ];

        for (const sec of chunkSecs) {
          const slices = cellMap.get(`${sec.id}__${pnum}`) ?? [];
          if (slices.length === 0) {
            row.push({
              text: 'Free',
              alignment: 'center',
              fontSize: scale.cellSub,
              italics: true,
              color: '#B45309',
              fillColor: isColor ? '#FEF7EC' : '#FFFFFF',
              margin: vCenterMargin(periodInnerH, scale.cellSub * 1.2),
            });
            continue;
          }

          const covered = new Set<DayOfWeek>();
          for (const sl of slices) for (const d of sl.days) covered.add(d);
          const missing = activeDaysAtP.filter((d) => !covered.has(d));

          if (slices.length === 1 && missing.length === 0) {
            const sl = slices[0];
            row.push({
              stack: [
                {
                  text: sl.subjectLine,
                  bold: true,
                  fontSize: scale.cellMain,
                  color: '#0F172A',
                },
                {
                  text: sl.teacherLine,
                  fontSize: scale.cellSub,
                  color: '#334155',
                  margin: [0, 1.5, 0, 0],
                },
              ],
              alignment: 'center',
              fillColor: isColor ? softPastelFill(sl.color) : '#FFFFFF',
              margin: vCenterMargin(periodInnerH, scale.cellMain * 1.2 + scale.cellSub * 1.2 + 2),
            });
          } else {
            const ordered = [...slices].sort(
              (a, b) => (DAY_ORDER[a.days[0]] ?? 99) - (DAY_ORDER[b.days[0]] ?? 99),
            );
            const lines = ordered.map((sl) => `${sl.compactLabel} · ${formatDayList(sl.days)}`);
            if (missing.length > 0) lines.push(`Free · ${formatDayList(missing)}`);
            row.push({
              text: lines.join('\n'),
              alignment: 'center',
              fontSize: scale.splitText,
              lineHeight: 1.15,
              color: '#0F172A',
              fillColor: isColor ? softPastelFill(ordered[0].color) : '#FFFFFF',
              margin: vCenterMargin(periodInnerH, lines.length * scale.splitText * 1.18),
            });
          }
        }
        body.push(row);
      }

      content.push({
        table: {
          headerRows: 1,
          widths: [88, ...chunkSecs.map(() => '*')],
          heights: (rowIndex: number) => rowHeights[rowIndex] ?? periodInnerH,
          body,
        },
        layout: {
          hLineColor: () => '#CBD5E1',
          vLineColor: () => '#CBD5E1',
          hLineWidth: () => 0.6,
          vLineWidth: () => 0.6,
          paddingLeft: () => scale.padX,
          paddingRight: () => scale.padX,
          paddingTop: () => scale.padY,
          paddingBottom: () => scale.padY,
        },
      });
    });
  }

  return {
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: PAGE_MARGINS,
    defaultStyle: { font: 'Roboto', color: '#0F172A', fontSize: 9 },
    footer: (currentPage, pageCount) => ({
      columns: [
        {
          text: `Generated with Slotify — ${input.schoolName}`,
          fontSize: 8,
          color: '#475569',
          margin: [26, 4, 0, 0],
        },
        {
          text: `Page ${currentPage} of ${pageCount}`,
          fontSize: 8,
          color: '#475569',
          alignment: 'right',
          margin: [0, 4, 26, 0],
        },
      ],
    }),
    content,
  };
}

/**
 * Builds an A4 Landscape, full-page Light-Mode Teacher-Wise PDF document definition.
 * - Stretches columns and rows to fill the full A4 landscape page
 * - One shift per page if a teacher teaches across multiple shifts (so text stays >= 8.5pt and spacious)
 * - Strictly >= 8pt text everywhere
 */
export function buildTeachersDocDef(
  input: TimetableInput,
  placements: MasterPlacement[],
  teacherIds: string[],
  opts: PdfExportOptions,
): TDocumentDefinitions {
  const secById = Object.fromEntries(input.sections.map((s) => [s.id, s]));
  const subjById = Object.fromEntries(input.subjects.map((s) => [s.id, s]));
  const egById = Object.fromEntries(input.electiveGroups.map((g) => [g.id, g]));
  const isColor = opts.colorMode === 'color';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const content: any[] = [];
  let pageAdded = false;

  for (const tid of teacherIds) {
    const teacher = input.teachers.find((t) => t.id === tid);
    if (!teacher) continue;

    const shiftsUsed = input.shifts.filter(
      (sh) => teacher.allowedShiftIds.length === 0 || teacher.allowedShiftIds.includes(sh.id),
    );

    const cellMap = new Map<string, { main: string; sub: string; color: string }>();
    const dayTotalsByShift = new Map<string, Record<string, number>>();
    let weeklyTotal = 0;

    for (const pl of placements) {
      if (!pl.teacherIds.includes(tid)) continue;
      const sh = input.shifts.find((s) => s.id === pl.shiftId);
      if (!sh) continue;
      const eff = getEffectiveDays(sh, input.workingDays, pl.days, pl.periodNumber, pl.blockSpan);
      if (eff.length === 0) continue;

      let main = '';
      let sub = '';
      let color = '#DBEAFE';

      if (pl.electiveGroupId) {
        const eg = egById[pl.electiveGroupId];
        const opt = eg?.options.find((o) => o.teacherId === tid);
        const subj = opt ? subjById[opt.subjectId] : undefined;
        main = pl.sectionIds.map((sid) => secById[sid]?.name || sid).join('/');
        sub = `${subj?.shortCode || 'Elec'} (${eg?.groupKind === 'COMMON_STREAM' ? 'All' : 'Elec'})`;
        color = subj?.color || '#CCFBF1';
      } else {
        main = secById[pl.sectionIds[0]]?.name || pl.sectionIds[0];
        const subj = subjById[pl.subjectIds[0]];
        sub = `${subj?.shortCode || pl.subjectIds[0]}${pl.blockSpan > 1 ? ' [2P]' : ''}`;
        color = subj?.color || '#DBEAFE';
      }

      const shTotals = dayTotalsByShift.get(sh.id) ?? {};
      for (const d of eff) {
        shTotals[d] = (shTotals[d] || 0) + pl.blockSpan;
        weeklyTotal += pl.blockSpan;
        for (let p = pl.periodNumber; p < pl.periodNumber + pl.blockSpan; p++) {
          cellMap.set(`${pl.shiftId}__${p}__${d}`, { main, sub, color });
        }
      }
      dayTotalsByShift.set(sh.id, shTotals);
    }

    // One shift per page so every teacher timetable fills A4 landscape cleanly at large readable type
    for (const sh of shiftsUsed) {
      if (pageAdded) {
        content.push({ text: '', pageBreak: 'before' });
      }
      pageAdded = true;

      const shiftLabel = shiftsUsed.length > 1 ? `  •  ${sh.name}` : '';
      const guestTag =
        teacher.isGuest && !teacher.name.toLowerCase().includes('guest') ? ' [Guest]' : '';
      content.push(
        buildSchoolHeader(
          input,
          `Teacher: ${teacher.name} (${teacher.shortCode})${guestTag}${shiftLabel}  •  Weekly Load: ${weeklyTotal}/${teacher.maxPeriodsPerWeek}  •  Max ${teacher.maxPeriodsPerDay}/day`,
          opts.logoDataUrl,
        ),
      );

      const padY = 4;
      const totalRows = 1 + sh.slots.length + 1; // header + all shift slots (incl. lunch/assembly) + daily total
      const totalPadAndBorder = totalRows * (2 * padY + 0.6) + 0.6;
      const availableInnerHeight = Math.max(260, TARGET_TABLE_TOTAL_HEIGHT - totalPadAndBorder);

      const headerInnerH = 26;
      const footerRowInnerH = 22;
      const lunchInnerH = 22;
      const breakInnerH = 18;
      let nonPeriodSum = 0;
      let periodCount = 0;
      for (const sl of sh.slots) {
        if (sl.kind === 'LUNCH') nonPeriodSum += lunchInnerH;
        else if (sl.kind !== 'PERIOD') nonPeriodSum += breakInnerH;
        else periodCount += 1;
      }
      const periodInnerH = Math.max(
        26,
        Math.floor(
          ((availableInnerHeight - headerInnerH - footerRowInnerH - nonPeriodSum) /
            Math.max(1, periodCount)) *
            10,
        ) / 10,
      );

      const rowHeights: number[] = [headerInnerH];

      const header = [
        {
          text: 'Period / Time',
          bold: true,
          fontSize: 9.5,
          color: '#FFFFFF',
          fillColor: '#1F3A5F',
          margin: vCenterMargin(headerInnerH, 11.5),
        },
        ...input.workingDays.map((d) => ({
          text: DAY_LABELS[d],
          bold: true,
          fontSize: 9.5,
          alignment: 'center',
          color: '#FFFFFF',
          fillColor: '#1F3A5F',
          margin: vCenterMargin(headerInnerH, 11.5),
        })),
      ];

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const body: any[][] = [header];

      for (const slot of sh.slots) {
        const timeStr = `${formatMinutes(slot.startMin)}–${formatMinutes(slot.endMin)}`;
        if (slot.kind === 'LUNCH') {
          rowHeights.push(lunchInnerH);
          const lunchFill = isColor ? '#F6E5D1' : '#F1F5F9';
          const lunchInk = isColor ? '#2D1E10' : '#0F172A';
          body.push([
            {
              stack: [
                { text: slot.label, bold: true, fontSize: 9, color: lunchInk },
                { text: timeStr, fontSize: 8, color: lunchInk },
              ],
              fillColor: lunchFill,
              margin: vCenterMargin(lunchInnerH, 19),
            },
            {
              text: `${slot.label.toUpperCase()}  (${timeStr})`,
              colSpan: input.workingDays.length,
              alignment: 'center',
              bold: true,
              fontSize: 10,
              color: lunchInk,
              fillColor: lunchFill,
              margin: vCenterMargin(lunchInnerH, 12),
            },
            ...Array.from({ length: Math.max(0, input.workingDays.length - 1) }, () => ({})),
          ]);
          continue;
        }

        if (slot.kind !== 'PERIOD') {
          rowHeights.push(breakInnerH);
          body.push([
            {
              stack: [
                { text: slot.label, bold: true, fontSize: 8.5, color: '#334155' },
                { text: timeStr, fontSize: 8, color: '#475569' },
              ],
              fillColor: '#F1F5F9',
              margin: vCenterMargin(breakInnerH, 17),
            },
            {
              text: `${slot.label.toUpperCase()}  (${timeStr})`,
              colSpan: input.workingDays.length,
              alignment: 'center',
              bold: true,
              fontSize: 8.5,
              color: '#334155',
              fillColor: '#F1F5F9',
              margin: vCenterMargin(breakInnerH, 10),
            },
            ...Array.from({ length: Math.max(0, input.workingDays.length - 1) }, () => ({})),
          ]);
          continue;
        }

        rowHeights.push(periodInnerH);
        const pnum = slot.periodNumber ?? slot.index;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const row: any[] = [
          {
            stack: [
              { text: slot.label, bold: true, fontSize: 9.5, color: '#0F172A' },
              { text: timeStr, fontSize: 8, color: '#475569', margin: [0, 1.5, 0, 0] },
            ],
            fillColor: '#F8FAFC',
            margin: vCenterMargin(periodInnerH, 21),
          },
        ];

        for (const d of input.workingDays) {
          if (pnum > getShiftActivePeriods(sh, d, input.workingDays)) {
            row.push({
              text: '—',
              alignment: 'center',
              fontSize: 9,
              color: '#94A3B8',
              fillColor: '#F1F5F9',
              margin: vCenterMargin(periodInnerH, 11),
            });
          } else {
            const val = cellMap.get(`${sh.id}__${pnum}__${d}`);
            row.push(
              val
                ? {
                    stack: [
                      { text: val.main, bold: true, fontSize: 10, color: '#0F172A' },
                      { text: val.sub, fontSize: 8.5, color: '#334155', margin: [0, 1.5, 0, 0] },
                    ],
                    alignment: 'center',
                    fillColor: isColor ? softPastelFill(val.color) : '#FFFFFF',
                    margin: vCenterMargin(periodInnerH, 22),
                  }
                : {
                    text: 'Free',
                    alignment: 'center',
                    fontSize: 8.5,
                    color: '#94A3B8',
                    margin: vCenterMargin(periodInnerH, 10),
                  },
            );
          }
        }
        body.push(row);
      }

      const shTotals = dayTotalsByShift.get(sh.id) ?? {};
      const shWeekly = Object.values(shTotals).reduce((a, b) => a + b, 0);
      rowHeights.push(footerRowInnerH);
      body.push([
        {
          text: `Daily Total (${shWeekly} / wk)`,
          bold: true,
          fontSize: 8.5,
          color: '#0F172A',
          fillColor: '#F1F5F9',
          margin: vCenterMargin(footerRowInnerH, 10.5),
        },
        ...input.workingDays.map((d) => ({
          text: String(shTotals[d] || 0),
          bold: true,
          fontSize: 9.5,
          alignment: 'center',
          color: '#0F172A',
          fillColor: '#F1F5F9',
          margin: vCenterMargin(footerRowInnerH, 11.5),
        })),
      ]);

      content.push({
        table: {
          headerRows: 1,
          widths: [108, ...input.workingDays.map(() => '*')],
          heights: (rowIndex: number) => rowHeights[rowIndex] ?? periodInnerH,
          body,
        },
        layout: {
          hLineColor: () => '#CBD5E1',
          vLineColor: () => '#CBD5E1',
          hLineWidth: () => 0.6,
          vLineWidth: () => 0.6,
          paddingLeft: () => 6,
          paddingRight: () => 6,
          paddingTop: () => padY,
          paddingBottom: () => padY,
        },
      });
    }
  }

  return {
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: PAGE_MARGINS,
    defaultStyle: { font: 'Roboto', color: '#0F172A', fontSize: 9 },
    footer: (currentPage, pageCount) => ({
      columns: [
        {
          text: `Generated with Slotify — ${input.schoolName}`,
          fontSize: 8,
          color: '#475569',
          margin: [26, 4, 0, 0],
        },
        {
          text: `Page ${currentPage} of ${pageCount}`,
          fontSize: 8,
          color: '#475569',
          alignment: 'right',
          margin: [0, 4, 26, 0],
        },
      ],
    }),
    content,
  };
}
