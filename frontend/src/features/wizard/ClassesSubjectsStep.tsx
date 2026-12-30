import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  GitBranch,
  Info,
  Layers,
  Plus,
  Sparkles,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type {
  CurriculumRequirement,
  DayOfWeek,
  ElectiveGroup,
  Resource,
  ResourceType,
  Section,
  Teacher,
  TimetableInput,
} from '../../types/timetable';
import {
  ALL_GRADES_CATALOG,
  DAY_LABELS,
  estimateActualWeeklyRange,
} from '../../presets/boardPresets';
import { getShiftActivePeriods } from '../../engine/validator';
import {
  addCustomStreamForGrade,
  addNextSectionForGrade,
  getStreamBalanceNotices,
} from '../../engine/sectionManager';

interface Props {
  input: TimetableInput;
  autoAssigning: boolean;
  focusSectionId?: string | null;
  onChange: (next: TimetableInput) => void;
  onAutoAssign: () => void;
  onJumpToAddTeacher: (subjectId: string, grade: string) => void;
  onJumpToEditTeacher: (teacherId: string) => void;
}

export const ClassesSubjectsStep: React.FC<Props> = ({
  input,
  autoAssigning,
  focusSectionId,
  onChange,
  onAutoAssign,
  onJumpToAddTeacher,
  onJumpToEditTeacher,
}) => {
  const [selectedSectionId, setSelectedSectionId] = useState<string>(
    focusSectionId || input.sections[0]?.id || '',
  );
  const [newStreamNameByGrade, setNewStreamNameByGrade] = useState<Record<string, string>>({});

  const [newResName, setNewResName] = useState('');
  const [newResType, setNewResType] = useState<ResourceType>('LAB');
  const [newResCap, setNewResCap] = useState(1);

  useEffect(() => {
    if (focusSectionId && input.sections.some((s) => s.id === focusSectionId)) {
      setSelectedSectionId(focusSectionId);
    }
  }, [focusSectionId, input.sections]);

  const selectedSection =
    input.sections.find((s) => s.id === selectedSectionId) ?? input.sections[0] ?? null;

  const shiftById = useMemo(
    () => Object.fromEntries(input.shifts.map((s) => [s.id, s])),
    [input.shifts],
  );
  const subjById = useMemo(
    () => Object.fromEntries(input.subjects.map((s) => [s.id, s])),
    [input.subjects],
  );
  const teacherById = useMemo(
    () => Object.fromEntries(input.teachers.map((t) => [t.id, t])),
    [input.teachers],
  );

  const sectionsByGrade = useMemo(() => {
    const map = new Map<string, Section[]>();
    for (const s of input.sections) {
      const arr = map.get(s.grade) ?? [];
      arr.push(s);
      map.set(s.grade, arr);
    }
    const order = (g: string) => {
      const i = ALL_GRADES_CATALOG.indexOf(g);
      return i >= 0 ? i : 99;
    };
    return Array.from(map.entries())
      .sort((a, b) => order(a[0]) - order(b[0]))
      .map(([grade, secs]) => ({
        grade,
        isStreamGrade: secs.some((s) => Boolean(s.streamGroupId)) || grade === '11' || grade === '12',
        sections: secs,
      }));
  }, [input.sections]);

  const streamBalanceNotices = useMemo(() => getStreamBalanceNotices(input), [input]);

  const getEligibleTeachers = (subjectId: string, grade: string, shiftId: string): Teacher[] => {
    return input.teachers.filter((t) => {
      const subjOk = t.subjectIds.length === 0 || t.subjectIds.includes(subjectId);
      const gradeOk =
        !t.eligibleGrades || t.eligibleGrades.length === 0 || t.eligibleGrades.includes(grade);
      const shiftOk = t.allowedShiftIds.length === 0 || t.allowedShiftIds.includes(shiftId);
      return subjOk && gradeOk && shiftOk;
    });
  };

  const teacherMinWeeklyLoad = useMemo(() => {
    const loads: Record<string, number> = {};
    const secById = Object.fromEntries(input.sections.map((s) => [s.id, s]));
    for (const r of input.requirements) {
      if (!r.teacherId) continue;
      const sh = shiftById[secById[r.sectionId]?.shiftId];
      const est = estimateActualWeeklyRange(r, sh, input.workingDays);
      loads[r.teacherId] = (loads[r.teacherId] || 0) + est.min;
    }
    for (const g of input.electiveGroups) {
      const sh = shiftById[g.shiftId];
      const est = estimateActualWeeklyRange(g, sh, input.workingDays);
      for (const opt of g.options) {
        if (opt.teacherId) loads[opt.teacherId] = (loads[opt.teacherId] || 0) + est.min;
      }
    }
    return loads;
  }, [input.requirements, input.electiveGroups, input.sections, input.workingDays, shiftById]);

  const sectionFillStats = useMemo(() => {
    const stats: Record<
      string,
      { minFilled: number; maxFilled: number; totalCapacity: number; satPinned: number; satCap: number }
    > = {};
    for (const sec of input.sections) {
      const sh = shiftById[sec.shiftId];
      const totalCapacity = sh
        ? input.workingDays.reduce((acc, d) => acc + getShiftActivePeriods(sh, d, input.workingDays), 0)
        : 40;
      const satCap = sh ? getShiftActivePeriods(sh, 'SAT', input.workingDays) : 0;
      stats[sec.id] = { minFilled: 0, maxFilled: 0, totalCapacity, satPinned: 0, satCap };
    }
    for (const r of input.requirements) {
      const st = stats[r.sectionId];
      if (!st) continue;
      const sh = shiftById[input.sections.find((s) => s.id === r.sectionId)?.shiftId ?? ''];
      const est = estimateActualWeeklyRange(r, sh, input.workingDays);
      st.minFilled += est.min;
      st.maxFilled += est.max;
      if (r.pinToSaturday) st.satPinned += r.periodsPerDay;
    }
    for (const g of input.electiveGroups) {
      const sh = shiftById[g.shiftId];
      const est = estimateActualWeeklyRange(g, sh, input.workingDays);
      for (const sid of g.sectionIds) {
        const st = stats[sid];
        if (!st) continue;
        st.minFilled += est.min;
        st.maxFilled += est.max;
        if (g.pinToSaturday) st.satPinned += g.periodsPerDay;
      }
    }
    return stats;
  }, [input.sections, input.requirements, input.electiveGroups, input.workingDays, shiftById]);

  const handleAddSectionForGrade = (grade: string) => {
    const { nextInput, createdSection } = addNextSectionForGrade(input, grade);
    onChange(nextInput);
    setSelectedSectionId(createdSection.id);
  };

  const handleAddStreamForGrade = (grade: string) => {
    const name = (newStreamNameByGrade[grade] || '').trim() || 'Humanities';
    const { nextInput, createdSection } = addCustomStreamForGrade(input, grade, name);
    onChange(nextInput);
    setSelectedSectionId(createdSection.id);
    setNewStreamNameByGrade((prev) => ({ ...prev, [grade]: '' }));
  };

  const removeSection = (secId: string) => {
    const remaining = input.sections.filter((s) => s.id !== secId);
    onChange({
      ...input,
      sections: remaining,
      requirements: input.requirements.filter((r) => r.sectionId !== secId),
      electiveGroups: input.electiveGroups
        .map((g) => ({ ...g, sectionIds: g.sectionIds.filter((id) => id !== secId) }))
        .filter((g) => g.sectionIds.length > 0),
    });
    if (selectedSectionId === secId) {
      setSelectedSectionId(remaining[0]?.id ?? '');
    }
  };

  const updateSection = (secId: string, patch: Partial<Section>) => {
    onChange({
      ...input,
      sections: input.sections.map((s) => (s.id === secId ? { ...s, ...patch } : s)),
    });
  };

  const addRequirement = (sectionId: string, subjectId: string) => {
    const sec = input.sections.find((s) => s.id === sectionId);
    const subj = subjById[subjectId];
    if (!sec || !subj) return;
    const blockSize = subj.defaultBlockSize ?? 1;
    const elig = getEligibleTeachers(subjectId, sec.grade, sec.shiftId);

    let streamSyncGroupId: string | null = null;
    if (sec.streamGroupId) {
      const existingReqs = input.requirements.filter((r) => r.sectionId === sectionId);
      const usedSlots = new Set(existingReqs.map((r) => r.streamSyncGroupId).filter(Boolean));
      for (let i = 1; i <= 6; i++) {
        const cand = `ssync_${sec.grade}_${i}`;
        if (!usedSlots.has(cand)) {
          streamSyncGroupId = cand;
          break;
        }
      }
    }

    const next: CurriculumRequirement = {
      id: `req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sectionId,
      subjectId,
      periodsPerDay: blockSize,
      blockSize,
      daysPerWeek: subj.category === 'ACTIVITY' || subj.category === 'LAB' ? 3 : null,
      fixedDays: null,
      pinToSaturday: false,
      streamSyncGroupId,
      teacherId: elig[0]?.id ?? null,
      resourceId: subj.requiredResourceId ?? null,
    };
    onChange({ ...input, requirements: [...input.requirements, next] });
  };

  const updateRequirement = (id: string, patch: Partial<CurriculumRequirement>) => {
    onChange({
      ...input,
      requirements: input.requirements.map((r) => {
        if (r.id !== id) return r;
        const merged = { ...r, ...patch };
        if (patch.blockSize !== undefined && merged.periodsPerDay % patch.blockSize !== 0) {
          merged.periodsPerDay = patch.blockSize;
        }
        return merged;
      }),
    });
  };

  const removeRequirement = (id: string) => {
    onChange({ ...input, requirements: input.requirements.filter((r) => r.id !== id) });
  };

  const toggleFixedDay = (req: CurriculumRequirement, day: DayOfWeek) => {
    const cur = req.fixedDays ?? [];
    const next = cur.includes(day) ? cur.filter((d) => d !== day) : [...cur, day];
    updateRequirement(req.id, {
      fixedDays: next.length > 0 ? next : null,
      daysPerWeek: next.length > 0 ? next.length : req.daysPerWeek,
    });
  };

  const addResource = () => {
    const name = newResName.trim();
    if (!name) return;
    const next: Resource = {
      id: `res_${Date.now()}`,
      name,
      type: newResType,
      capacity: Math.max(1, newResCap),
    };
    onChange({ ...input, resources: [...input.resources, next] });
    setNewResName('');
  };

  const removeResource = (id: string) => {
    onChange({
      ...input,
      resources: input.resources.filter((r) => r.id !== id),
      requirements: input.requirements.map((req) =>
        req.resourceId === id ? { ...req, resourceId: null } : req,
      ),
    });
  };

  const addElectiveGroup = () => {
    const shId = selectedSection?.shiftId || input.shifts[0]?.id;
    if (!shId) return;
    const grade = selectedSection?.grade || input.sections[0]?.grade || '9';
    const sameGradeSecs = input.sections
      .filter((s) => s.shiftId === shId && s.grade === grade)
      .map((s) => s.id);
    const langSubjs = input.subjects.filter(
      (s) => s.category === 'LANGUAGE' || s.category === 'ELECTIVE',
    );
    const options = (langSubjs.length >= 2 ? langSubjs.slice(0, 2) : input.subjects.slice(0, 2)).map(
      (subj) => ({
        subjectId: subj.id,
        teacherId: getEligibleTeachers(subj.id, grade, shId)[0]?.id ?? input.teachers[0]?.id ?? '',
        resourceId: subj.requiredResourceId ?? null,
      }),
    );
    const grp: ElectiveGroup = {
      id: `eg_${Date.now()}`,
      name: `Class ${grade} Parallel Elective`,
      shiftId: shId,
      groupKind: 'ELECTIVE',
      sectionIds: sameGradeSecs.length > 0 ? sameGradeSecs : input.sections.slice(0, 1).map((s) => s.id),
      periodsPerDay: 1,
      blockSize: 1,
      daysPerWeek: null,
      fixedDays: null,
      pinToSaturday: false,
      options,
    };
    onChange({ ...input, electiveGroups: [...input.electiveGroups, grp] });
  };

  const updateElectiveGroup = (id: string, patch: Partial<ElectiveGroup>) => {
    onChange({
      ...input,
      electiveGroups: input.electiveGroups.map((g) => (g.id === id ? { ...g, ...patch } : g)),
    });
  };

  const removeElectiveGroup = (id: string) => {
    onChange({
      ...input,
      electiveGroups: input.electiveGroups.filter((g) => g.id !== id),
    });
  };

  const sectionReqs = selectedSection
    ? input.requirements.filter((r) => r.sectionId === selectedSection.id)
    : [];
  const sectionCommonGroups = selectedSection
    ? input.electiveGroups.filter(
        (g) => g.groupKind === 'COMMON_STREAM' && g.sectionIds.includes(selectedSection.id),
      )
    : [];
  const selectedShift = selectedSection ? shiftById[selectedSection.shiftId] : undefined;
  const hasHalfSat =
    selectedShift !== undefined &&
    input.workingDays.includes('SAT') &&
    selectedShift.saturdayPeriods > 0 &&
    selectedShift.saturdayPeriods < selectedShift.weekdayPeriods;

  const selectedStat = selectedSection ? sectionFillStats[selectedSection.id] : null;
  const unassignedCount = input.requirements.filter((r) => !r.teacherId).length;

  return (
    <div className="space-y-6">
      {/* Global summary bar + Auto-Assign */}
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4 shadow-card sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-0.5">
          <h2 className="text-base font-semibold text-ink">
            Classes, Streams &amp; Teacher Assignments
          </h2>
          <p className="text-xs text-muted">
            Section A (and Class 11–12 streams) are created automatically when you pick a grade.
            Click <strong>+ Add section</strong> to copy subjects into B, C, etc.
          </p>
        </div>
        <button
          type="button"
          disabled={autoAssigning}
          onClick={onAutoAssign}
          className="btn-primary w-full sm:w-auto"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {autoAssigning
            ? 'Auto-Assigning…'
            : unassignedCount > 0
              ? `Auto-Assign Teachers (${unassignedCount} unassigned)`
              : 'Re-run Auto-Assign'}
        </button>
      </div>

      {/* Unequal Stream Balance Notice Banner */}
      {streamBalanceNotices.length > 0 && (
        <div className="space-y-2 rounded-lg border border-warning-border bg-warning-soft p-4 text-xs text-warning">
          {streamBalanceNotices.map((n) => (
            <div key={n.streamGroupId} className="flex items-start gap-2">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{n.message}</span>
            </div>
          ))}
        </div>
      )}

      {/* Main layout: single-column on phones, 2-column on desktop */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Sections grouped by Grade */}
        <aside className="min-w-0 space-y-4 lg:col-span-4">
          <div className="rounded-lg border border-border bg-surface p-4 shadow-card">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">
              Classes &amp; Sections ({input.sections.length})
            </div>

            <div className="mt-3 max-h-[460px] space-y-4 overflow-y-auto pr-1">
              {sectionsByGrade.map(({ grade, isStreamGrade, sections }) => (
                <div key={grade} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                      Class {grade}
                      {isStreamGrade && (
                        <span className="inline-flex items-center gap-1 rounded bg-primary-soft px-1.5 py-0.5 text-[10px] font-medium text-primary">
                          <Layers className="h-2.5 w-2.5" /> Streams
                        </span>
                      )}
                    </span>
                    {!isStreamGrade && (
                      <button
                        type="button"
                        onClick={() => handleAddSectionForGrade(grade)}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-md border border-secondary-border bg-secondary px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-secondary-hover sm:min-h-0"
                      >
                        <Plus className="h-3 w-3" /> Add section
                      </button>
                    )}
                  </div>

                  {sections.map((sec) => {
                    const st = sectionFillStats[sec.id];
                    const isSelected = selectedSection?.id === sec.id;
                    const hasFree = st && st.maxFilled < st.totalCapacity;
                    const hasOver = st && st.minFilled > st.totalCapacity;
                    return (
                      <div
                        key={sec.id}
                        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition ${
                          isSelected
                            ? 'border-primary bg-primary-soft'
                            : 'border-border bg-surface hover:bg-surface-subtle'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedSectionId(sec.id)}
                          className="min-h-[44px] min-w-0 flex-1 text-left sm:min-h-0"
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-ink">{sec.name}</span>
                            {sec.streamName && (
                              <span className="truncate text-[11px] font-medium text-primary">
                                {sec.streamName}
                              </span>
                            )}
                          </div>
                          {st && (
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] tabular-nums">
                              <span
                                className={
                                  hasOver
                                    ? 'font-semibold text-danger'
                                    : hasFree
                                      ? 'font-medium text-warning'
                                      : 'text-accent'
                                }
                              >
                                {st.maxFilled}/{st.totalCapacity} periods/wk
                              </span>
                              {hasFree && (
                                <span className="rounded bg-warning-soft px-1.5 py-0.5 text-[10px] font-medium text-warning">
                                  {st.totalCapacity - st.maxFilled} Free
                                </span>
                              )}
                              {hasOver && (
                                <span className="rounded bg-danger-soft px-1.5 py-0.5 text-[10px] font-medium text-danger">
                                  Too many
                                </span>
                              )}
                            </div>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => removeSection(sec.id)}
                          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger sm:min-h-[32px] sm:min-w-[32px]"
                          title={sec.streamName ? 'Remove stream' : 'Remove section'}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}

                  {isStreamGrade && (
                    <div className="flex items-center gap-1.5 pt-1">
                      <input
                        type="text"
                        value={newStreamNameByGrade[grade] || ''}
                        onChange={(e) =>
                          setNewStreamNameByGrade((prev) => ({
                            ...prev,
                            [grade]: e.target.value,
                          }))
                        }
                        placeholder="Add stream (e.g. Humanities)"
                        className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs sm:min-h-0"
                      />
                      <button
                        type="button"
                        onClick={() => handleAddStreamForGrade(grade)}
                        className="btn-secondary shrink-0 px-2.5 py-1"
                      >
                        <Plus className="h-3 w-3" /> Stream
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Limited Resources (Labs / Playground) */}
          <div className="rounded-lg border border-border bg-surface p-4 shadow-card">
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
              <Building2 className="h-3.5 w-3.5" /> Labs &amp; Shared Rooms ({input.resources.length})
            </div>
            <div className="mt-3 space-y-1.5">
              {input.resources.map((res) => (
                <div
                  key={res.id}
                  className="flex items-center justify-between rounded-lg border border-border px-2.5 py-1.5 text-xs"
                >
                  <div className="min-w-0 truncate">
                    <span className="font-medium text-ink">{res.name}</span>
                    <span className="ml-2 text-[11px] text-muted tabular-nums">
                      Cap: {res.capacity}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeResource(res.id)}
                    className="flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger sm:min-h-[30px] sm:min-w-[30px]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-12">
              <input
                type="text"
                value={newResName}
                onChange={(e) => setNewResName(e.target.value)}
                placeholder="Lab / Room name"
                className="min-h-[44px] rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs sm:col-span-6 sm:min-h-0"
              />
              <select
                value={newResType}
                onChange={(e) => setNewResType(e.target.value as ResourceType)}
                className="min-h-[44px] rounded-lg border border-border bg-surface px-2 py-1.5 text-xs sm:col-span-3 sm:min-h-0"
              >
                <option value="LAB">Lab</option>
                <option value="PLAYGROUND">Ground</option>
                <option value="HALL">Hall</option>
                <option value="CLASSROOM">Room</option>
              </select>
              <input
                type="number"
                min={1}
                max={20}
                value={newResCap}
                onChange={(e) => setNewResCap(Number(e.target.value))}
                className="min-h-[44px] rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs tabular-nums sm:col-span-3 sm:min-h-0"
              />
            </div>
            <button type="button" onClick={addResource} className="btn-secondary mt-2 w-full">
              <Plus className="h-3.5 w-3.5" /> Add Room / Lab
            </button>
          </div>
        </aside>

        {/* Right: Selected Section Curriculum + Common Stream Subjects + Electives */}
        <div className="min-w-0 space-y-6 lg:col-span-8">
          {selectedSection ? (
            <section className="rounded-lg border border-border bg-surface p-4 shadow-card sm:p-6">
              <div className="flex flex-col gap-4 border-b border-border pb-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold text-ink">
                      {selectedSection.streamName
                        ? `${selectedSection.name} — ${selectedSection.streamName}`
                        : `Class ${selectedSection.name}`}
                    </h3>
                    {selectedSection.streamGroupId && (
                      <input
                        type="text"
                        value={selectedSection.streamName || ''}
                        onChange={(e) =>
                          updateSection(selectedSection.id, { streamName: e.target.value })
                        }
                        aria-label="Stream name"
                        className="min-h-[40px] rounded-lg border border-border bg-surface-subtle px-2.5 py-1 text-xs text-ink sm:min-h-0"
                      />
                    )}
                  </div>
                  <p className="text-xs text-muted">
                    {selectedShift?.name} · {selectedShift?.weekdayPeriods} weekday periods
                    {hasHalfSat ? ` · Half-day Saturday: P1–P${selectedShift?.saturdayPeriods}` : ''}
                  </p>
                </div>

                {/* Shift + Class Teacher Period 1 Selector */}
                <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
                  {input.shifts.length > 1 && (
                    <label className="flex flex-col gap-1 text-xs text-muted sm:flex-row sm:items-center sm:gap-1.5">
                      <span>Shift:</span>
                      <select
                        value={selectedSection.shiftId}
                        onChange={(e) =>
                          updateSection(selectedSection.id, { shiftId: e.target.value })
                        }
                        className="min-h-[44px] rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-ink sm:min-h-0"
                      >
                        {input.shifts.map((sh) => (
                          <option key={sh.id} value={sh.id}>
                            {sh.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="flex flex-col gap-1 text-xs font-medium text-muted sm:flex-row sm:items-center sm:gap-1.5">
                    <span className="inline-flex items-center gap-1">
                      <span className="badge-ct">CT</span> Class Teacher (P1):
                    </span>
                    <select
                      value={selectedSection.classTeacherId || ''}
                      onChange={(e) =>
                        updateSection(selectedSection.id, {
                          classTeacherId: e.target.value || null,
                        })
                      }
                      className="min-h-[44px] rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-ink sm:min-h-0"
                    >
                      <option value="">None</option>
                      {input.teachers
                        .filter(
                          (t) =>
                            t.allowedShiftIds.length === 0 ||
                            t.allowedShiftIds.includes(selectedSection.shiftId),
                        )
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({t.shortCode})
                          </option>
                        ))}
                    </select>
                  </label>
                </div>
              </div>

              {/* Plain-Language Pre-Check Banners */}
              {selectedStat && selectedStat.maxFilled < selectedStat.totalCapacity && (
                <div className="mt-4 flex items-start gap-2 rounded-lg border border-warning-border bg-warning-soft p-3 text-xs text-warning">
                  <Info className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    Class {selectedSection.name} has{' '}
                    <strong className="tabular-nums">
                      {selectedStat.totalCapacity - selectedStat.maxFilled}
                    </strong>{' '}
                    open period(s) out of {selectedStat.totalCapacity}. They will appear as{' '}
                    <strong>&ldquo;Free&rdquo;</strong> in the timetable unless you add an optional
                    subject.
                  </span>
                </div>
              )}

              {selectedStat && selectedStat.minFilled > selectedStat.totalCapacity && (
                <div className="mt-4 flex items-start gap-2 rounded-lg border border-danger-border bg-danger-soft p-3 text-xs text-danger">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    Class {selectedSection.name} requests at least{' '}
                    <strong className="tabular-nums">{selectedStat.minFilled}</strong> periods a
                    week, but the shift only has{' '}
                    <strong className="tabular-nums">{selectedStat.totalCapacity}</strong>. Remove{' '}
                    {selectedStat.minFilled - selectedStat.totalCapacity} periods or turn a subject
                    into a split-day class.
                  </span>
                </div>
              )}

              {selectedStat &&
                selectedStat.satCap > 0 &&
                selectedStat.satPinned > selectedStat.satCap && (
                  <div className="mt-3 flex items-start gap-2 rounded-lg border border-danger-border bg-danger-soft p-3 text-xs text-danger">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      Class {selectedSection.name} has {selectedStat.satPinned} subjects kept on
                      Saturday, but half-day Saturday only has {selectedStat.satCap} periods. Uncheck
                      Saturday on {selectedStat.satPinned - selectedStat.satCap} subject(s).
                    </span>
                  </div>
                )}

              {/* Common Subjects for Class 11/12 Streams (Combined Group) */}
              {sectionCommonGroups.length > 0 && (
                <div className="mt-4 space-y-2 rounded-lg border border-border bg-surface-subtle p-3">
                  <div className="text-xs font-semibold text-ink">
                    Common Subjects (Scheduled Together Across All Class {selectedSection.grade}{' '}
                    Streams)
                  </div>
                  <p className="text-[11px] text-muted">
                    One teacher and one room take all streams in this grade together during the same
                    period.
                  </p>
                  {sectionCommonGroups.map((grp) => {
                    const opt = grp.options[0];
                    const subj = opt ? subjById[opt.subjectId] : undefined;
                    const elig = opt
                      ? getEligibleTeachers(opt.subjectId, selectedSection.grade, selectedSection.shiftId)
                      : [];
                    return (
                      <div
                        key={grp.id}
                        className="flex flex-col gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink">{subj?.name || grp.name}</span>
                          <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">
                            Combined ({grp.sectionIds.length} streams)
                          </span>
                          <span className="text-[11px] text-muted tabular-nums">
                            {grp.daysPerWeek ? `Split ${grp.daysPerWeek}d/wk` : 'Daily'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <select
                            value={opt?.teacherId || ''}
                            onChange={(e) => {
                              if (!opt) return;
                              updateElectiveGroup(grp.id, {
                                options: [{ ...opt, teacherId: e.target.value }],
                              });
                            }}
                            className={`min-h-[44px] flex-1 rounded-lg border px-2 py-1 text-xs sm:min-h-0 sm:flex-none ${
                              !opt?.teacherId
                                ? 'border-danger-border bg-danger-soft text-danger'
                                : 'border-border bg-surface text-ink'
                            }`}
                          >
                            <option value="">
                              {elig.length === 0 ? 'Add teacher in Step 2' : 'Select combined teacher…'}
                            </option>
                            {elig.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name} ({t.shortCode})
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => removeElectiveGroup(grp.id)}
                            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger sm:min-h-[32px] sm:min-w-[32px]"
                            title="Remove common subject"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Section / Stream Requirements Table */}
              <div className="mt-4 space-y-2.5">
                {sectionReqs.map((req) => {
                  const subj = subjById[req.subjectId];
                  const eligible = getEligibleTeachers(
                    req.subjectId,
                    selectedSection.grade,
                    selectedSection.shiftId,
                  );
                  const assigned = req.teacherId ? teacherById[req.teacherId] : undefined;
                  const assignedLoad = assigned ? teacherMinWeeklyLoad[assigned.id] ?? 0 : 0;
                  const teacherOver = assigned && assignedLoad > assigned.maxPeriodsPerWeek;
                  const est = estimateActualWeeklyRange(req, selectedShift, input.workingDays);
                  const notDivisible = req.periodsPerDay % req.blockSize !== 0;

                  return (
                    <div
                      key={req.id}
                      className="rounded-lg border border-border bg-surface p-3"
                      style={{
                        borderLeftWidth: '3px',
                        borderLeftColor: subj?.color || '#bfdbfe',
                      }}
                    >
                      <div className="grid grid-cols-1 items-center gap-3 sm:grid-cols-12 sm:gap-2">
                        {/* Subject + actual weekly */}
                        <div className="sm:col-span-3">
                          <div className="text-xs font-semibold text-ink">
                            {subj?.name || req.subjectId}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted tabular-nums">
                            <span className="rounded bg-surface-subtle px-1.5 py-0.5 font-medium text-ink">
                              Actual: {est.label}
                            </span>
                            {req.blockSize === 2 && (
                              <span className="rounded bg-primary-soft px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                2P Lab
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Daily Periods + Length + Split Days */}
                        <div className="grid grid-cols-3 gap-2 sm:col-span-3 sm:gap-1.5">
                          <label className="text-[11px] text-muted">
                            P/day
                            <input
                              type="number"
                              min={1}
                              max={4}
                              value={req.periodsPerDay}
                              onChange={(e) =>
                                updateRequirement(req.id, { periodsPerDay: Number(e.target.value) })
                              }
                              className="mt-0.5 block min-h-[44px] w-full rounded-lg border border-border bg-surface px-2 py-1 text-xs text-ink tabular-nums sm:min-h-0"
                            />
                          </label>
                          <label className="text-[11px] text-muted">
                            Length
                            <select
                              value={req.blockSize}
                              onChange={(e) =>
                                updateRequirement(req.id, { blockSize: Number(e.target.value) })
                              }
                              className="mt-0.5 block min-h-[44px] w-full rounded-lg border border-border bg-surface px-1.5 py-1 text-xs text-ink sm:min-h-0"
                            >
                              <option value={1}>1P</option>
                              <option value={2}>2P</option>
                            </select>
                          </label>
                          <label className="text-[11px] text-muted">
                            Days/wk
                            <select
                              value={req.daysPerWeek ?? 'FULL'}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === 'FULL') {
                                  updateRequirement(req.id, { daysPerWeek: null, fixedDays: null });
                                } else {
                                  updateRequirement(req.id, {
                                    daysPerWeek: Number(val),
                                    fixedDays: null,
                                  });
                                }
                              }}
                              className="mt-0.5 block min-h-[44px] w-full rounded-lg border border-border bg-surface px-1.5 py-1 text-xs text-ink tabular-nums sm:min-h-0"
                            >
                              <option value="FULL">All ({input.workingDays.length}d)</option>
                              {[1, 2, 3, 4, 5]
                                .filter((n) => n < input.workingDays.length)
                                .map((n) => (
                                  <option key={n} value={n}>
                                    Split {n}d
                                  </option>
                                ))}
                            </select>
                          </label>
                        </div>

                        {/* Eligible-Only Teacher Dropdown */}
                        <div className="sm:col-span-4">
                          <label className="block text-[11px] text-muted">Eligible Teacher</label>
                          <select
                            value={req.teacherId || ''}
                            onChange={(e) =>
                              updateRequirement(req.id, { teacherId: e.target.value || null })
                            }
                            className={`mt-0.5 min-h-[44px] w-full rounded-lg border px-2 py-1 text-xs sm:min-h-0 ${
                              !req.teacherId || eligible.length === 0
                                ? 'border-danger-border bg-danger-soft text-danger'
                                : 'border-border bg-surface text-ink'
                            }`}
                          >
                            <option value="">
                              {eligible.length === 0
                                ? 'No eligible teacher — add in Step 2'
                                : 'Select teacher…'}
                            </option>
                            {eligible.map((t) => {
                              const load = teacherMinWeeklyLoad[t.id] ?? 0;
                              return (
                                <option key={t.id} value={t.id}>
                                  {t.name} ({t.shortCode}) · {load}/{t.maxPeriodsPerWeek}p
                                </option>
                              );
                            })}
                          </select>
                        </div>

                        {/* Keep on Saturday + Remove */}
                        <div className="flex items-center justify-end gap-2 sm:col-span-2">
                          {hasHalfSat && (
                            <label
                              title="Keep this subject inside Saturday periods"
                              className={`inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium sm:min-h-0 ${
                                req.pinToSaturday
                                  ? 'border-accent bg-accent-soft text-accent'
                                  : 'border-secondary-border bg-secondary text-muted hover:text-ink'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={Boolean(req.pinToSaturday)}
                                onChange={(e) =>
                                  updateRequirement(req.id, { pinToSaturday: e.target.checked })
                                }
                                className="h-3.5 w-3.5 accent-[var(--color-accent)]"
                              />
                              Sat
                            </label>
                          )}
                          <button
                            type="button"
                            onClick={() => removeRequirement(req.id)}
                            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger sm:min-h-[32px] sm:min-w-[32px]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Stream Sync Row selector for Classes 11-12 */}
                      {selectedSection.streamGroupId && (
                        <div className="mt-2 flex flex-col gap-1.5 border-t border-border pt-2 text-[11px] sm:flex-row sm:items-center sm:gap-2">
                          <span className="font-medium text-muted">Synchronized Stream Block:</span>
                          <select
                            value={req.streamSyncGroupId || ''}
                            onChange={(e) =>
                              updateRequirement(req.id, {
                                streamSyncGroupId: e.target.value || null,
                              })
                            }
                            className="min-h-[40px] rounded border border-border bg-surface-subtle px-2 py-1 text-[11px] text-ink sm:min-h-0"
                          >
                            <option value="">Independent (not synced)</option>
                            {[1, 2, 3, 4, 5, 6].map((slot) => (
                              <option key={slot} value={`ssync_${selectedSection.grade}_${slot}`}>
                                Stream Block {slot} (runs with sibling streams)
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {/* Optional Fixed Days row for Split Subjects */}
                      {req.daysPerWeek !== null && req.daysPerWeek !== undefined && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border pt-2 text-[11px]">
                          <span className="text-muted">
                            {req.fixedDays && req.fixedDays.length > 0
                              ? 'Fixed days:'
                              : 'Auto contiguous days (optional: choose fixed days):'}
                          </span>
                          {input.workingDays.map((day) => {
                            const on = req.fixedDays?.includes(day) ?? false;
                            return (
                              <button
                                key={day}
                                type="button"
                                onClick={() => toggleFixedDay(req, day)}
                                className={`min-h-[36px] min-w-[40px] rounded border px-2 py-0.5 text-[10px] font-medium sm:min-h-0 sm:min-w-0 ${
                                  on
                                    ? 'border-primary bg-primary text-primary-fg'
                                    : 'border-secondary-border bg-secondary text-muted hover:text-ink'
                                }`}
                              >
                                {DAY_LABELS[day]}
                              </button>
                            );
                          })}
                          {req.fixedDays && req.fixedDays.length > 0 && (
                            <button
                              type="button"
                              onClick={() => updateRequirement(req.id, { fixedDays: null })}
                              className="text-[11px] font-medium text-primary hover:underline"
                            >
                              Let Slotify pick
                            </button>
                          )}
                        </div>
                      )}

                      {/* Plain-Language Inline Warnings + Direct Fix Button */}
                      {(eligible.length === 0 || teacherOver || notDivisible) && (
                        <div className="mt-2 flex flex-col gap-2 rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-[11px] text-warning sm:flex-row sm:items-center sm:justify-between">
                          <span className="flex items-start gap-1.5">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>
                              {notDivisible
                                ? `Double periods need an even number of periods per day. Change periods per day to 2 or switch to single periods.`
                                : eligible.length === 0
                                  ? `No teacher is marked eligible for ${subj?.name} in Class ${selectedSection.grade}. Add a teacher or enable this subject and grade on an existing teacher.`
                                  : `${assigned?.name} is assigned ${assignedLoad} periods a week, but their limit is ${assigned?.maxPeriodsPerWeek}. Give ${assignedLoad - (assigned?.maxPeriodsPerWeek ?? 0)} periods to another teacher or raise their limit.`}
                            </span>
                          </span>
                          {!notDivisible && (
                            <button
                              type="button"
                              onClick={() =>
                                teacherOver && assigned
                                  ? onJumpToEditTeacher(assigned.id)
                                  : onJumpToAddTeacher(req.subjectId, selectedSection.grade)
                              }
                              className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1 rounded-md border border-secondary-border bg-secondary px-2.5 py-1 text-[11px] font-medium text-ink hover:bg-secondary-hover sm:min-h-0"
                            >
                              <UserPlus className="h-3 w-3" />
                              {teacherOver ? `Edit ${assigned?.shortCode}'s limit` : 'Add teacher'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Add Subject to Section */}
              <div className="mt-4 flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center">
                <span className="text-xs font-medium text-muted">
                  Add subject to {selectedSection.name}:
                </span>
                <select
                  defaultValue=""
                  onChange={(e) => {
                    if (e.target.value) {
                      addRequirement(selectedSection.id, e.target.value);
                      e.target.value = '';
                    }
                  }}
                  className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-ink sm:min-h-0 sm:w-auto"
                >
                  <option value="">+ Choose subject…</option>
                  {input.subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.shortCode})
                    </option>
                  ))}
                </select>
              </div>
            </section>
          ) : (
            <div className="rounded-lg border border-dashed border-border bg-surface p-8 text-center text-xs text-muted">
              Select a grade in Step 1 to auto-create its sections and subjects.
            </div>
          )}

          {/* Parallel Elective / 2nd Language Groups */}
          <section className="rounded-lg border border-border bg-surface p-4 shadow-card sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <GitBranch className="h-4 w-4 text-primary" />
                  Parallel Elective &amp; 2nd/3rd Language Groups (
                  {input.electiveGroups.filter((g) => g.groupKind !== 'COMMON_STREAM').length})
                </h3>
                <p className="mt-0.5 text-xs text-muted">
                  Scheduled together across selected sections in the same period; moving an elective
                  moves all its sections together.
                </p>
              </div>
              <button
                type="button"
                onClick={addElectiveGroup}
                className="btn-secondary w-full sm:w-auto"
              >
                <Plus className="h-3.5 w-3.5" /> Add Elective Group
              </button>
            </div>

            {input.electiveGroups.filter((g) => g.groupKind !== 'COMMON_STREAM').length > 0 && (
              <div className="mt-4 space-y-3">
                {input.electiveGroups
                  .filter((g) => g.groupKind !== 'COMMON_STREAM')
                  .map((grp) => (
                    <div
                      key={grp.id}
                      className="space-y-2.5 rounded-lg border border-border bg-surface-subtle p-3"
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={grp.name}
                          onChange={(e) => updateElectiveGroup(grp.id, { name: e.target.value })}
                          className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-semibold text-ink sm:min-h-0"
                        />
                        <button
                          type="button"
                          onClick={() => removeElectiveGroup(grp.id)}
                          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger sm:min-h-[32px] sm:min-w-[32px]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-muted">Sections:</span>
                        {input.sections
                          .filter((s) => s.shiftId === grp.shiftId)
                          .map((s) => {
                            const on = grp.sectionIds.includes(s.id);
                            return (
                              <button
                                key={s.id}
                                type="button"
                                onClick={() => {
                                  const next = on
                                    ? grp.sectionIds.filter((id) => id !== s.id)
                                    : [...grp.sectionIds, s.id];
                                  if (next.length > 0) updateElectiveGroup(grp.id, { sectionIds: next });
                                }}
                                className={`min-h-[36px] rounded border px-2 py-0.5 text-[11px] font-medium sm:min-h-0 ${
                                  on
                                    ? 'border-primary bg-primary text-primary-fg'
                                    : 'border-secondary-border bg-secondary text-muted'
                                }`}
                              >
                                {s.name}
                              </button>
                            );
                          })}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                        <span>
                          Options:{' '}
                          {grp.options
                            .map(
                              (o) =>
                                `${subjById[o.subjectId]?.shortCode || o.subjectId} (${teacherById[o.teacherId]?.shortCode || '?'})`,
                            )
                            .join(' / ')}
                        </span>
                        <span>·</span>
                        <span className="tabular-nums">{grp.periodsPerDay}P/day</span>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
