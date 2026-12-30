import React, { useState } from 'react';
import { AlertTriangle, BookOpen, Clock, ImagePlus, Plus, Trash2 } from 'lucide-react';
import type {
  BoardPreset,
  DayOfWeek,
  Shift,
  Subject,
  SubjectCategory,
  TimetableInput,
} from '../../types/timetable';
import {
  ALL_GRADES_CATALOG,
  BOARD_PRESETS,
  DAY_LABELS,
  buildShiftSlots,
  formatMinutes,
  parseTimeToMinutes,
} from '../../presets/boardPresets';
import {
  hasGradeEditedData,
  removeGradeAndItsData,
  selectGradeWithAutoSections,
} from '../../engine/sectionManager';

interface Props {
  input: TimetableInput;
  logoDataUrl: string | null;
  onChange: (next: TimetableInput) => void;
  onLogoChange: (url: string | null) => void;
}

const ALL_DAYS: DayOfWeek[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const SUBJECT_PALETTE = [
  '#bfdbfe',
  '#c7d2fe',
  '#bbf7d0',
  '#fde68a',
  '#fbcfe8',
  '#ddd6fe',
  '#a5f3fc',
  '#fed7aa',
  '#fecaca',
  '#99f6e4',
  '#d9f99d',
  '#e2e8f0',
];

export const SchoolSetupStep: React.FC<Props> = ({
  input,
  logoDataUrl,
  onChange,
  onLogoChange,
}) => {
  const [newSubjName, setNewSubjName] = useState('');
  const [newSubjCode, setNewSubjCode] = useState('');
  const [newSubjCat, setNewSubjCat] = useState<SubjectCategory>('CORE');
  const [newSubjBlock, setNewSubjBlock] = useState<number>(1);
  const [newSubjColor, setNewSubjColor] = useState('#bfdbfe');
  const [pendingRemoveGrade, setPendingRemoveGrade] = useState<{
    grade: string;
    summary: string;
  } | null>(null);

  const gradesOffered =
    input.gradesOffered && input.gradesOffered.length > 0
      ? input.gradesOffered
      : Array.from(new Set(input.sections.map((s) => s.grade)));

  const handleBoardSwitch = (board: BoardPreset) => {
    const meta = BOARD_PRESETS[board];
    const hasSat = meta.defaultWorkingDays.includes('SAT');
    const updatedShifts = input.shifts.map((sh, idx) => {
      const { slots, endMin } = buildShiftSlots({
        startMin: idx === 0 ? meta.defaultStartMin : sh.startMin,
        numPeriods: meta.defaultWeekdayPeriods,
        periodDuration: meta.defaultPeriodMinutes,
        lunchAfterPeriod: meta.defaultLunchAfterPeriod,
        lunchDuration: meta.defaultLunchMinutes,
        assemblyDuration: meta.defaultAssemblyMinutes,
        assemblyLabel: idx === 0 ? 'Morning Assembly' : 'Afternoon Assembly',
      });
      return {
        ...sh,
        startMin: idx === 0 ? meta.defaultStartMin : sh.startMin,
        endMin,
        weekdayPeriods: meta.defaultWeekdayPeriods,
        saturdayPeriods: hasSat ? meta.defaultSaturdayPeriods : 0,
        slots,
      };
    });
    onChange({
      ...input,
      boardPreset: board,
      workingDays: [...meta.defaultWorkingDays],
      gradesOffered: [...meta.defaultGrades],
      shifts: updatedShifts,
      subjects: meta.defaultSubjects.map((s) => ({ ...s })),
    });
  };

  const toggleDay = (day: DayOfWeek) => {
    const exists = input.workingDays.includes(day);
    if (exists && input.workingDays.length <= 1) return;
    const nextDays = exists
      ? input.workingDays.filter((d) => d !== day)
      : ALL_DAYS.filter((d) => d === day || input.workingDays.includes(d));
    const hasSat = nextDays.includes('SAT');
    const nextShifts = input.shifts.map((sh) => ({
      ...sh,
      saturdayPeriods: hasSat ? (sh.saturdayPeriods > 0 ? sh.saturdayPeriods : Math.min(4, sh.weekdayPeriods)) : 0,
    }));
    onChange({ ...input, workingDays: nextDays, shifts: nextShifts });
  };

  const toggleGrade = (grade: string) => {
    const exists = gradesOffered.includes(grade);
    if (exists) {
      if (gradesOffered.length <= 1) return;
      const check = hasGradeEditedData(input, grade);
      if (check.hasEdits) {
        setPendingRemoveGrade({ grade, summary: check.summary });
        return;
      }
      onChange(removeGradeAndItsData(input, grade));
      return;
    }
    onChange(selectGradeWithAutoSections(input, grade));
  };

  const updateShiftStructure = (
    shiftId: string,
    patch: {
      name?: string;
      startMin?: number;
      weekdayPeriods?: number;
      saturdayPeriods?: number;
      periodDuration?: number;
      lunchAfterPeriod?: number;
      lunchDuration?: number;
      assemblyDuration?: number;
    },
  ) => {
    const nextShifts: Shift[] = input.shifts.map((sh) => {
      if (sh.id !== shiftId) return sh;
      const periodSlots = sh.slots.filter((s) => s.kind === 'PERIOD');
      const curPeriodDur = periodSlots[0] ? periodSlots[0].endMin - periodSlots[0].startMin : 40;
      const lunchSlot = sh.slots.find((s) => s.kind === 'LUNCH');
      const curLunchDur = lunchSlot ? lunchSlot.endMin - lunchSlot.startMin : 30;
      const curLunchAfter = lunchSlot
        ? sh.slots.filter((s) => s.kind === 'PERIOD' && s.index < lunchSlot.index).length
        : 4;
      const asmSlot = sh.slots.find((s) => s.kind === 'ASSEMBLY');
      const curAsmDur = asmSlot ? asmSlot.endMin - asmSlot.startMin : 15;

      const startMin = patch.startMin ?? sh.startMin;
      const weekdayPeriods = Math.max(1, Math.min(12, patch.weekdayPeriods ?? sh.weekdayPeriods));
      const satEnabled = input.workingDays.includes('SAT');
      const saturdayPeriods = satEnabled
        ? Math.max(0, Math.min(weekdayPeriods, patch.saturdayPeriods ?? sh.saturdayPeriods))
        : 0;
      const periodDuration = Math.max(20, Math.min(90, patch.periodDuration ?? curPeriodDur));
      const lunchAfterPeriod = Math.max(0, Math.min(weekdayPeriods - 1, patch.lunchAfterPeriod ?? curLunchAfter));
      const lunchDuration = Math.max(0, Math.min(90, patch.lunchDuration ?? curLunchDur));
      const assemblyDuration = Math.max(0, Math.min(45, patch.assemblyDuration ?? curAsmDur));

      const { slots, endMin } = buildShiftSlots({
        startMin,
        numPeriods: weekdayPeriods,
        periodDuration,
        lunchAfterPeriod,
        lunchDuration,
        assemblyDuration,
        assemblyLabel: (patch.name ?? sh.name).toLowerCase().includes('afternoon')
          ? 'Afternoon Assembly'
          : 'Morning Assembly',
      });

      return {
        ...sh,
        name: patch.name ?? sh.name,
        startMin,
        endMin,
        weekdayPeriods,
        saturdayPeriods,
        slots,
      };
    });
    onChange({ ...input, shifts: nextShifts });
  };

  const addShift = () => {
    const id = `shift_${Date.now()}`;
    const startMin = 795; // 13:15
    const { slots, endMin } = buildShiftSlots({
      startMin,
      numPeriods: 8,
      periodDuration: 35,
      lunchAfterPeriod: 4,
      lunchDuration: 25,
      assemblyDuration: 10,
      assemblyLabel: 'Afternoon Assembly',
    });
    onChange({
      ...input,
      shifts: [
        ...input.shifts,
        {
          id,
          name: `Shift ${input.shifts.length + 1} (Afternoon)`,
          startMin,
          endMin,
          weekdayPeriods: 8,
          saturdayPeriods: input.workingDays.includes('SAT') ? 4 : 0,
          slots,
        },
      ],
    });
  };

  const removeShift = (shiftId: string) => {
    if (input.shifts.length <= 1) return;
    const remaining = input.shifts.filter((s) => s.id !== shiftId);
    const fallbackShiftId = remaining[0].id;
    onChange({
      ...input,
      shifts: remaining,
      sections: input.sections.map((sec) =>
        sec.shiftId === shiftId ? { ...sec, shiftId: fallbackShiftId } : sec,
      ),
      teachers: input.teachers.map((t) => ({
        ...t,
        allowedShiftIds: t.allowedShiftIds.filter((sid) => sid !== shiftId),
      })),
      electiveGroups: input.electiveGroups.filter((g) => g.shiftId !== shiftId),
    });
  };

  const addSubject = () => {
    const name = newSubjName.trim();
    if (!name) return;
    const code = (newSubjCode.trim() || name.slice(0, 3)).toUpperCase().slice(0, 5);
    const next: Subject = {
      id: `sub_${Date.now()}`,
      name,
      shortCode: code,
      color: newSubjColor,
      category: newSubjCat,
      defaultBlockSize: newSubjBlock,
      requiredResourceId: null,
    };
    onChange({ ...input, subjects: [...input.subjects, next] });
    setNewSubjName('');
    setNewSubjCode('');
  };

  const updateSubject = (id: string, patch: Partial<Subject>) => {
    onChange({
      ...input,
      subjects: input.subjects.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    });
  };

  const removeSubject = (id: string) => {
    onChange({
      ...input,
      subjects: input.subjects.filter((s) => s.id !== id),
      requirements: input.requirements.filter((r) => r.subjectId !== id),
      teachers: input.teachers.map((t) => ({
        ...t,
        subjectIds: t.subjectIds.filter((sid) => sid !== id),
      })),
    });
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') onLogoChange(reader.result);
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="space-y-6">
      {/* 1. School Identity & Board Preset */}
      <section className="rounded-lg border border-border bg-surface p-4 shadow-card sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-ink">School Details &amp; Board Preset</h2>
            <p className="mt-1 text-xs text-muted">
              Appears on the Master Grid header and exported PDF/Excel sheets.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {logoDataUrl && (
              <img
                src={logoDataUrl}
                alt="School logo"
                className="h-9 w-9 rounded-lg border border-border object-contain p-0.5"
              />
            )}
            <label className="btn-secondary cursor-pointer px-3">
              <ImagePlus className="h-3.5 w-3.5 text-muted" />
              {logoDataUrl ? 'Change Logo' : 'Upload Logo'}
              <input type="file" accept="image/*" onChange={handleLogoUpload} className="hidden" />
            </label>
            {logoDataUrl && (
              <button
                type="button"
                onClick={() => onLogoChange(null)}
                className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger-soft sm:min-h-[36px]"
              >
                Remove
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-muted">School Name</label>
            <input
              type="text"
              value={input.schoolName}
              onChange={(e) => onChange({ ...input, schoolName: e.target.value })}
              className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink sm:min-h-0"
              placeholder="e.g. Bharati Vidya Mandir Senior Secondary School"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted">Academic Year</label>
            <input
              type="text"
              value={input.academicYear}
              onChange={(e) => onChange({ ...input, academicYear: e.target.value })}
              className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink tabular-nums sm:min-h-0"
              placeholder="2026-27"
            />
          </div>
        </div>

        <div className="mt-4">
          <label className="mb-2 block text-xs font-medium text-muted">Board Preset</label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {(['CBSE', 'ICSE', 'STATE'] as BoardPreset[]).map((b) => {
              const active = input.boardPreset === b;
              return (
                <button
                  key={b}
                  type="button"
                  onClick={() => handleBoardSwitch(b)}
                  className={`min-h-[44px] rounded-lg border p-3 text-left transition ${
                    active
                      ? 'border-primary bg-primary-soft'
                      : 'border-border bg-surface hover:bg-surface-subtle'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink">{BOARD_PRESETS[b].name}</span>
                    {active && (
                      <span className="rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-primary-fg">
                        Active
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-snug text-muted">
                    {BOARD_PRESETS[b].tagline}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Working Days & Grades Offered */}
        <div className="mt-6 grid grid-cols-1 gap-6 border-t border-border pt-6 md:grid-cols-2">
          <div>
            <label className="mb-2 block text-xs font-medium text-muted">Working Days</label>
            <div className="flex flex-wrap gap-2">
              {ALL_DAYS.map((day) => {
                const on = input.workingDays.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => toggleDay(day)}
                    className={`min-h-[44px] min-w-[48px] rounded-md border px-3 py-1.5 text-xs font-medium transition sm:min-h-[34px] ${
                      on
                        ? 'border-primary bg-primary text-primary-fg hover:bg-primary-hover'
                        : 'border-secondary-border bg-secondary text-muted hover:bg-secondary-hover hover:text-ink'
                    }`}
                  >
                    {DAY_LABELS[day]}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] text-muted">
              Every working day shares one grid per shift; half-day Saturday runs the first N
              periods of the same grid.
            </p>
          </div>

          <div>
            <label className="mb-2 block text-xs font-medium text-muted">
              Grades Offered ({gradesOffered.length} selected)
            </label>
            <div className="flex flex-wrap gap-2">
              {ALL_GRADES_CATALOG.map((g) => {
                const on = gradesOffered.includes(g);
                const isSenior = g === '11' || g === '12';
                return (
                  <button
                    key={g}
                    type="button"
                    onClick={() => toggleGrade(g)}
                    className={`min-h-[44px] min-w-[44px] rounded-md border px-2.5 py-1.5 text-xs font-medium tabular-nums transition sm:min-h-[34px] sm:min-w-[40px] ${
                      on
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-secondary-border bg-secondary text-muted hover:bg-secondary-hover hover:text-ink'
                    }`}
                  >
                    {g}
                    {isSenior && (
                      <span className="ml-1 text-[9px] font-semibold opacity-80">Streams</span>
                    )}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] text-muted">
              Selecting a grade automatically creates Section A with board default subjects (or
              Science PCM, Science PCB &amp; Commerce streams for Classes 11–12).
            </p>
          </div>
        </div>

        {/* Confirm Grade Deselection Modal when edited data exists */}
        {pendingRemoveGrade && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="w-full max-w-md rounded-lg border border-border bg-surface p-6 shadow-elevated">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
                <div>
                  <h3 className="text-sm font-semibold text-ink">
                    Remove Class {pendingRemoveGrade.grade}?
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-muted">
                    Class {pendingRemoveGrade.grade} has edited data ({pendingRemoveGrade.summary}).
                    Deselecting this grade will remove those sections and their subject/teacher
                    assignments.
                  </p>
                </div>
              </div>
              <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setPendingRemoveGrade(null)}
                  className="btn-secondary w-full sm:w-auto"
                >
                  Keep Class {pendingRemoveGrade.grade}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChange(removeGradeAndItsData(input, pendingRemoveGrade.grade));
                    setPendingRemoveGrade(null);
                  }}
                  className="inline-flex min-h-[44px] w-full items-center justify-center rounded-md bg-danger px-4 py-2 text-xs font-medium text-white hover:opacity-90 sm:min-h-[36px] sm:w-auto"
                >
                  Remove Class {pendingRemoveGrade.grade}
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 2. Shifts & Bell Structure */}
      <section className="rounded-lg border border-border bg-surface p-4 shadow-card sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-ink">Shifts &amp; Period Timings</h2>
            <p className="mt-1 text-xs text-muted">
              Configure weekday periods, half-day Saturday period count, assembly, and lunch break
              for each shift.
            </p>
          </div>
          <button type="button" onClick={addShift} className="btn-secondary w-full sm:w-auto">
            <Plus className="h-3.5 w-3.5" /> Add Shift
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {input.shifts.map((sh) => {
            const pSlots = sh.slots.filter((s) => s.kind === 'PERIOD');
            const pDur = pSlots[0] ? pSlots[0].endMin - pSlots[0].startMin : 40;
            const lunch = sh.slots.find((s) => s.kind === 'LUNCH');
            const lunchDur = lunch ? lunch.endMin - lunch.startMin : 0;
            const lunchAfter = lunch
              ? sh.slots.filter((s) => s.kind === 'PERIOD' && s.index < lunch.index).length
              : 4;
            const asm = sh.slots.find((s) => s.kind === 'ASSEMBLY');
            const asmDur = asm ? asm.endMin - asm.startMin : 0;
            const hasSat = input.workingDays.includes('SAT');

            return (
              <div
                key={sh.id}
                className="space-y-4 rounded-lg border border-border bg-surface-subtle p-4"
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <input
                    type="text"
                    value={sh.name}
                    onChange={(e) => updateShiftStructure(sh.id, { name: e.target.value })}
                    className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-sm font-semibold text-ink sm:min-h-0 sm:w-auto sm:min-w-[220px]"
                  />
                  <div className="flex items-center justify-between gap-3 text-xs text-muted tabular-nums sm:justify-end">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5" />
                      {formatMinutes(sh.startMin)} – {formatMinutes(sh.endMin)}
                    </span>
                    {input.shifts.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeShift(sh.id)}
                        className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger sm:min-h-[34px] sm:min-w-[34px]"
                        title="Remove shift"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-7">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-muted">Start Time</label>
                    <input
                      type="time"
                      value={formatMinutes(sh.startMin)}
                      onChange={(e) =>
                        updateShiftStructure(sh.id, { startMin: parseTimeToMinutes(e.target.value) })
                      }
                      className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs tabular-nums sm:min-h-0"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-muted">
                      Weekday Periods
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={12}
                      value={sh.weekdayPeriods}
                      onChange={(e) =>
                        updateShiftStructure(sh.id, { weekdayPeriods: Number(e.target.value) })
                      }
                      className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs tabular-nums sm:min-h-0"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-muted">
                      Saturday Periods
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={sh.weekdayPeriods}
                      disabled={!hasSat}
                      value={hasSat ? sh.saturdayPeriods : 0}
                      onChange={(e) =>
                        updateShiftStructure(sh.id, { saturdayPeriods: Number(e.target.value) })
                      }
                      className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs tabular-nums disabled:opacity-50 sm:min-h-0"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-muted">
                      Period (min)
                    </label>
                    <input
                      type="number"
                      min={20}
                      max={90}
                      value={pDur}
                      onChange={(e) =>
                        updateShiftStructure(sh.id, { periodDuration: Number(e.target.value) })
                      }
                      className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs tabular-nums sm:min-h-0"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-muted">
                      Assembly (min)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={45}
                      value={asmDur}
                      onChange={(e) =>
                        updateShiftStructure(sh.id, { assemblyDuration: Number(e.target.value) })
                      }
                      className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs tabular-nums sm:min-h-0"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-muted">
                      Lunch After P#
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={Math.max(1, sh.weekdayPeriods - 1)}
                      value={lunchAfter}
                      onChange={(e) =>
                        updateShiftStructure(sh.id, { lunchAfterPeriod: Number(e.target.value) })
                      }
                      className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs tabular-nums sm:min-h-0"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-muted">
                      Lunch (min)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={lunchDur}
                      onChange={(e) =>
                        updateShiftStructure(sh.id, { lunchDuration: Number(e.target.value) })
                      }
                      className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs tabular-nums sm:min-h-0"
                    />
                  </div>
                </div>

                {/* Live bell timeline */}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {sh.slots.map((slot) => {
                    const isSat =
                      slot.kind === 'PERIOD' &&
                      hasSat &&
                      sh.saturdayPeriods > 0 &&
                      (slot.periodNumber ?? 0) <= sh.saturdayPeriods;
                    return (
                      <div
                        key={slot.index}
                        className={`rounded-md border px-2 py-1 text-[11px] tabular-nums ${
                          slot.kind === 'LUNCH'
                            ? 'border-transparent bg-lunch font-semibold text-lunch-fg'
                            : slot.kind !== 'PERIOD'
                              ? 'border-border bg-surface text-muted'
                              : isSat
                                ? 'border-accent/40 bg-accent-soft text-ink'
                                : 'border-border bg-surface text-ink'
                        }`}
                      >
                        <span className="font-medium">
                          {slot.kind === 'PERIOD' ? `P${slot.periodNumber}` : slot.label}
                        </span>
                        {isSat && sh.saturdayPeriods < sh.weekdayPeriods && (
                          <span className="ml-1 text-[10px] font-semibold text-accent">Sat</span>
                        )}
                        <span className="ml-1.5 opacity-80">
                          {formatMinutes(slot.startMin)}–{formatMinutes(slot.endMin)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. Subject Catalog */}
      <section className="rounded-lg border border-border bg-surface p-4 shadow-card sm:p-6">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-primary" />
          <h2 className="text-base font-semibold text-ink">
            Subject Catalog ({input.subjects.length})
          </h2>
        </div>
        <p className="mt-1 text-xs text-muted">
          Confirm the subjects offered across your school before adding teachers in Step 2.
        </p>

        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {input.subjects.map((subj) => (
            <div
              key={subj.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2"
              style={{ borderLeftWidth: '3px', borderLeftColor: subj.color }}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-xs font-semibold text-ink">{subj.name}</span>
                  <span className="shrink-0 rounded bg-surface-subtle px-1.5 py-0.5 text-[10px] font-medium text-muted">
                    {subj.shortCode}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-muted">
                  <span>{subj.category}</span>
                  <span>·</span>
                  <label className="inline-flex items-center gap-1">
                    Period length:
                    <select
                      value={subj.defaultBlockSize ?? 1}
                      onChange={(e) =>
                        updateSubject(subj.id, { defaultBlockSize: Number(e.target.value) })
                      }
                      className="min-h-[32px] rounded border border-border bg-surface px-1.5 py-0.5 text-[11px] text-ink sm:min-h-0"
                    >
                      <option value={1}>Single (1P)</option>
                      <option value={2}>Double (2P)</option>
                    </select>
                  </label>
                </div>
              </div>
              <button
                type="button"
                onClick={() => removeSubject(subj.id)}
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger sm:min-h-[32px] sm:min-w-[32px]"
                title="Remove subject"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        {/* Add subject bar */}
        <div className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-border bg-surface-subtle p-3 sm:grid-cols-12 sm:items-end">
          <div className="sm:col-span-4">
            <label className="mb-1 block text-[11px] font-medium text-muted">Subject Name</label>
            <input
              type="text"
              value={newSubjName}
              onChange={(e) => setNewSubjName(e.target.value)}
              placeholder="e.g. Robotics Lab"
              className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs sm:min-h-0"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-muted">Code</label>
            <input
              type="text"
              value={newSubjCode}
              onChange={(e) => setNewSubjCode(e.target.value)}
              placeholder="ROB"
              maxLength={5}
              className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs uppercase sm:min-h-0"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-muted">Category</label>
            <select
              value={newSubjCat}
              onChange={(e) => setNewSubjCat(e.target.value as SubjectCategory)}
              className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2 py-1.5 text-xs sm:min-h-0"
            >
              <option value="CORE">Core</option>
              <option value="LANGUAGE">Language</option>
              <option value="ELECTIVE">Elective</option>
              <option value="LAB">Lab</option>
              <option value="ACTIVITY">Activity</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-muted">Length</label>
            <select
              value={newSubjBlock}
              onChange={(e) => setNewSubjBlock(Number(e.target.value))}
              className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2 py-1.5 text-xs sm:min-h-0"
            >
              <option value={1}>Single (1P)</option>
              <option value={2}>Double (2P)</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <button type="button" onClick={addSubject} className="btn-primary w-full">
              <Plus className="h-3.5 w-3.5" /> Add
            </button>
          </div>
          <div className="sm:col-span-12">
            <label className="mb-1 block text-[11px] font-medium text-muted">Color Edge</label>
            <div className="flex flex-wrap items-center gap-1.5">
              {SUBJECT_PALETTE.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setNewSubjColor(c)}
                  aria-label={`Color ${c}`}
                  className={`h-8 w-8 rounded-md border sm:h-6 sm:w-6 ${
                    newSubjColor === c ? 'border-primary ring-2 ring-primary/40' : 'border-border'
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
