import React, { useMemo, useState } from 'react';
import { Filter, Plus, Search, Trash2, UserCheck, Users } from 'lucide-react';
import type { DayOfWeek, Teacher, TimeWindow, TimetableInput } from '../../types/timetable';
import {
  ALL_GRADES_CATALOG,
  DAY_LABELS,
  formatMinutes,
  parseTimeToMinutes,
} from '../../presets/boardPresets';

interface Props {
  input: TimetableInput;
  initialFilterSubjectId?: string | null;
  initialFilterGrade?: string | null;
  focusTeacherId?: string | null;
  onClearInitialFilter?: () => void;
  onChange: (next: TimetableInput) => void;
}

export const TeachersStep: React.FC<Props> = ({
  input,
  initialFilterSubjectId,
  initialFilterGrade,
  focusTeacherId,
  onClearInitialFilter,
  onChange,
}) => {
  const [search, setSearch] = useState('');
  const [filterSubject, setFilterSubject] = useState<string>(initialFilterSubjectId || 'ALL');
  const [filterGrade, setFilterGrade] = useState<string>(initialFilterGrade || 'ALL');
  const [groupBy, setGroupBy] = useState<'none' | 'subject' | 'grade'>('none');
  const [expandedId, setExpandedId] = useState<string | null>(input.teachers[0]?.id ?? null);

  const gradesAvailable = useMemo(() => {
    const set = new Set<string>(input.gradesOffered ?? []);
    for (const s of input.sections) set.add(s.grade);
    for (const t of input.teachers) for (const g of t.eligibleGrades ?? []) set.add(g);
    const ordered = ALL_GRADES_CATALOG.filter((g) => set.has(g));
    return ordered.length > 0 ? ordered : ['6', '7', '8', '9', '10'];
  }, [input.gradesOffered, input.sections, input.teachers]);

  const subjById = useMemo(
    () => Object.fromEntries(input.subjects.map((s) => [s.id, s])),
    [input.subjects],
  );

  React.useEffect(() => {
    if (initialFilterSubjectId) setFilterSubject(initialFilterSubjectId);
    if (initialFilterGrade) setFilterGrade(initialFilterGrade);
    if (focusTeacherId) {
      setFilterSubject('ALL');
      setFilterGrade('ALL');
      setSearch('');
      setExpandedId(focusTeacherId);
    }
  }, [initialFilterSubjectId, initialFilterGrade, focusTeacherId]);

  const addTeacher = () => {
    const idx = input.teachers.length + 1;
    const defaultSubj =
      filterSubject !== 'ALL' ? [filterSubject] : input.subjects[0] ? [input.subjects[0].id] : [];
    const defaultGrades = filterGrade !== 'ALL' ? [filterGrade] : [...gradesAvailable];
    const next: Teacher = {
      id: `t_${Date.now()}`,
      name: `New Teacher ${idx}`,
      shortCode: `T${idx}`,
      subjectIds: defaultSubj,
      eligibleGrades: defaultGrades,
      allowedShiftIds: input.shifts.map((s) => s.id),
      maxPeriodsPerDay: 6,
      maxPeriodsPerWeek: 32,
      maxConsecutivePeriods: 3,
      isGuest: false,
      availability: null,
    };
    onChange({ ...input, teachers: [next, ...input.teachers] });
    setExpandedId(next.id);
    if (onClearInitialFilter) onClearInitialFilter();
  };

  const updateTeacher = (id: string, patch: Partial<Teacher>) => {
    onChange({
      ...input,
      teachers: input.teachers.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    });
  };

  const removeTeacher = (id: string) => {
    onChange({
      ...input,
      teachers: input.teachers.filter((t) => t.id !== id),
      sections: input.sections.map((s) =>
        s.classTeacherId === id ? { ...s, classTeacherId: null } : s,
      ),
      requirements: input.requirements.map((r) =>
        r.teacherId === id ? { ...r, teacherId: null } : r,
      ),
    });
  };

  const toggleTeacherArray = (
    t: Teacher,
    field: 'subjectIds' | 'eligibleGrades' | 'allowedShiftIds',
    value: string,
  ) => {
    const cur = t[field] ?? [];
    const next = cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value];
    updateTeacher(t.id, { [field]: next });
  };

  const toggleGuest = (t: Teacher, isGuest: boolean) => {
    if (!isGuest) {
      updateTeacher(t.id, { isGuest: false, availability: null });
      return;
    }
    const minStart = Math.min(...input.shifts.map((s) => s.startMin));
    const maxEnd = Math.max(...input.shifts.map((s) => s.endMin));
    const avail: Partial<Record<DayOfWeek, TimeWindow[]>> = {};
    for (const d of input.workingDays.slice(0, Math.min(3, input.workingDays.length))) {
      avail[d] = [{ startMin: minStart, endMin: maxEnd }];
    }
    updateTeacher(t.id, { isGuest: true, availability: avail });
  };

  const toggleGuestDay = (t: Teacher, day: DayOfWeek) => {
    const avail = { ...(t.availability ?? {}) };
    if (avail[day] && avail[day]!.length > 0) {
      delete avail[day];
    } else {
      const minStart = Math.min(...input.shifts.map((s) => s.startMin));
      const maxEnd = Math.max(...input.shifts.map((s) => s.endMin));
      avail[day] = [{ startMin: minStart, endMin: maxEnd }];
    }
    updateTeacher(t.id, { availability: avail });
  };

  const updateGuestWindow = (t: Teacher, day: DayOfWeek, field: 'startMin' | 'endMin', val: number) => {
    const avail = { ...(t.availability ?? {}) };
    const existing = avail[day]?.[0] ?? { startMin: 480, endMin: 840 };
    avail[day] = [{ ...existing, [field]: val }];
    updateTeacher(t.id, { availability: avail });
  };

  const filteredTeachers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return input.teachers.filter((t) => {
      if (q && !t.name.toLowerCase().includes(q) && !t.shortCode.toLowerCase().includes(q)) {
        return false;
      }
      if (filterSubject !== 'ALL' && !t.subjectIds.includes(filterSubject)) {
        return false;
      }
      if (
        filterGrade !== 'ALL' &&
        t.eligibleGrades &&
        t.eligibleGrades.length > 0 &&
        !t.eligibleGrades.includes(filterGrade)
      ) {
        return false;
      }
      return true;
    });
  }, [input.teachers, search, filterSubject, filterGrade]);

  const grouped = useMemo(() => {
    if (groupBy === 'none') {
      return [{ key: 'all', title: `Teachers (${filteredTeachers.length})`, list: filteredTeachers }];
    }
    const map = new Map<string, Teacher[]>();
    if (groupBy === 'subject') {
      for (const t of filteredTeachers) {
        const subjs = t.subjectIds.length > 0 ? t.subjectIds : ['__unassigned__'];
        for (const sid of subjs) {
          const title = sid === '__unassigned__' ? 'No Subject Assigned' : subjById[sid]?.name || sid;
          const arr = map.get(title) ?? [];
          arr.push(t);
          map.set(title, arr);
        }
      }
    } else {
      for (const t of filteredTeachers) {
        const gs = t.eligibleGrades && t.eligibleGrades.length > 0 ? t.eligibleGrades : ['All Grades'];
        for (const g of gs) {
          const title = g === 'All Grades' ? g : `Class ${g}`;
          const arr = map.get(title) ?? [];
          arr.push(t);
          map.set(title, arr);
        }
      }
    }
    return Array.from(map.entries()).map(([title, list]) => ({ key: title, title, list }));
  }, [filteredTeachers, groupBy, subjById]);

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-border bg-surface p-4 shadow-card sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
              <Users className="h-4 w-4 text-primary" />
              Teachers &amp; Qualifications ({input.teachers.length})
            </h2>
            <p className="mt-1 text-xs text-muted">
              Set each teacher&apos;s subjects, grades, shifts, daily/weekly limits, and Guest
              Teacher days. Step 3 automatically filters teacher lists by eligibility.
            </p>
          </div>

          <button type="button" onClick={addTeacher} className="btn-primary w-full sm:w-auto">
            <Plus className="h-3.5 w-3.5" /> Add Teacher
          </button>
        </div>

        {/* Filter & Group Bar (single-column stacked on phones) */}
        <div className="mt-4 grid grid-cols-1 gap-2 rounded-lg border border-border bg-surface-subtle p-3 sm:grid-cols-2 lg:grid-cols-12">
          <div className="relative sm:col-span-2 lg:col-span-5">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search teacher or code…"
              className="min-h-[44px] w-full rounded-lg border border-border bg-surface py-1.5 pl-8 pr-3 text-xs sm:min-h-[36px]"
            />
          </div>

          <div className="flex items-center gap-1.5 lg:col-span-3">
            <Filter className="hidden h-3.5 w-3.5 shrink-0 text-muted lg:block" />
            <select
              value={filterSubject}
              onChange={(e) => setFilterSubject(e.target.value)}
              aria-label="Filter by subject"
              className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs sm:min-h-[36px]"
            >
              <option value="ALL">All Subjects</option>
              {input.subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <select
              value={filterGrade}
              onChange={(e) => setFilterGrade(e.target.value)}
              aria-label="Filter by grade"
              className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs sm:min-h-[36px]"
            >
              <option value="ALL">All Grades</option>
              {gradesAvailable.map((g) => (
                <option key={g} value={g}>
                  Class {g}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <select
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value as 'none' | 'subject' | 'grade')}
              aria-label="Group teachers"
              className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs sm:min-h-[36px]"
            >
              <option value="none">No Grouping</option>
              <option value="subject">Group by Subject</option>
              <option value="grade">Group by Grade</option>
            </select>
          </div>
        </div>

        {/* Teacher List */}
        <div className="mt-4 space-y-5">
          {grouped.map((grp) => (
            <div key={grp.key} className="space-y-2">
              {groupBy !== 'none' && (
                <div className="text-xs font-semibold uppercase tracking-wide text-muted">
                  {grp.title} ({grp.list.length})
                </div>
              )}

              {grp.list.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted">
                  No teachers match the current filters.
                </div>
              ) : (
                grp.list.map((t) => {
                  const isOpen = expandedId === t.id;
                  return (
                    <div
                      key={`${grp.key}_${t.id}`}
                      className="rounded-lg border border-border bg-surface"
                    >
                      <div className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-4">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isOpen ? null : t.id)}
                          className="flex min-h-[44px] min-w-0 flex-1 flex-wrap items-center gap-2 text-left sm:min-h-0"
                        >
                          <span className="inline-flex h-7 min-w-[36px] items-center justify-center rounded-md bg-primary-soft px-2 text-xs font-semibold text-primary">
                            {t.shortCode}
                          </span>
                          <span className="text-sm font-semibold text-ink">{t.name}</span>
                          {t.isGuest && <span className="badge-guest">Guest</span>}
                          <span className="text-xs text-muted">
                            {t.subjectIds.map((sid) => subjById[sid]?.shortCode || sid).join(', ') ||
                              'No subject'}
                          </span>
                          <span className="text-xs text-muted tabular-nums">
                            · Max {t.maxPeriodsPerDay}/day, {t.maxPeriodsPerWeek}/wk
                          </span>
                        </button>

                        <div className="flex items-center gap-2 self-end sm:self-auto">
                          <button
                            type="button"
                            onClick={() => setExpandedId(isOpen ? null : t.id)}
                            className="btn-secondary px-3 py-1.5"
                          >
                            {isOpen ? 'Done' : 'Edit'}
                          </button>
                          <button
                            type="button"
                            onClick={() => removeTeacher(t.id)}
                            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger sm:min-h-[36px] sm:min-w-[36px]"
                            title="Delete teacher"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      {isOpen && (
                        <div className="space-y-4 border-t border-border bg-surface-subtle p-4">
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                            <div className="sm:col-span-2">
                              <label className="mb-1 block text-[11px] font-medium text-muted">
                                Full Name
                              </label>
                              <input
                                type="text"
                                value={t.name}
                                onChange={(e) => updateTeacher(t.id, { name: e.target.value })}
                                className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs sm:min-h-0"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-muted">
                                Short Code
                              </label>
                              <input
                                type="text"
                                maxLength={5}
                                value={t.shortCode}
                                onChange={(e) =>
                                  updateTeacher(t.id, { shortCode: e.target.value.toUpperCase() })
                                }
                                className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs uppercase sm:min-h-0"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-muted">
                                Max / Day
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={14}
                                value={t.maxPeriodsPerDay}
                                onChange={(e) =>
                                  updateTeacher(t.id, { maxPeriodsPerDay: Number(e.target.value) })
                                }
                                className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs tabular-nums sm:min-h-0"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-[11px] font-medium text-muted">
                                Max / Week
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={72}
                                value={t.maxPeriodsPerWeek}
                                onChange={(e) =>
                                  updateTeacher(t.id, { maxPeriodsPerWeek: Number(e.target.value) })
                                }
                                className="min-h-[44px] w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs tabular-nums sm:min-h-0"
                              />
                            </div>
                          </div>

                          {/* Subjects Multi-select */}
                          <div>
                            <label className="mb-1.5 block text-[11px] font-medium text-muted">
                              Subjects Eligible to Teach
                            </label>
                            <div className="flex flex-wrap gap-1.5">
                              {input.subjects.map((s) => {
                                const on = t.subjectIds.includes(s.id);
                                return (
                                  <button
                                    key={s.id}
                                    type="button"
                                    onClick={() => toggleTeacherArray(t, 'subjectIds', s.id)}
                                    className={`min-h-[44px] rounded-md border px-2.5 py-1 text-xs font-medium transition sm:min-h-[32px] ${
                                      on
                                        ? 'border-primary bg-primary text-primary-fg hover:bg-primary-hover'
                                        : 'border-secondary-border bg-secondary text-muted hover:bg-secondary-hover hover:text-ink'
                                    }`}
                                  >
                                    {s.name} ({s.shortCode})
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* Grades & Shifts Multi-select */}
                          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            <div>
                              <label className="mb-1.5 block text-[11px] font-medium text-muted">
                                Eligible Grades
                              </label>
                              <div className="flex flex-wrap gap-1.5">
                                {gradesAvailable.map((g) => {
                                  const on = (t.eligibleGrades ?? []).includes(g);
                                  return (
                                    <button
                                      key={g}
                                      type="button"
                                      onClick={() => toggleTeacherArray(t, 'eligibleGrades', g)}
                                      className={`min-h-[44px] min-w-[44px] rounded-md border px-2 py-1 text-xs font-medium tabular-nums sm:min-h-[32px] sm:min-w-[36px] ${
                                        on
                                          ? 'border-accent bg-accent-soft text-accent'
                                          : 'border-secondary-border bg-secondary text-muted hover:bg-secondary-hover hover:text-ink'
                                      }`}
                                    >
                                      {g}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            <div>
                              <label className="mb-1.5 block text-[11px] font-medium text-muted">
                                Allowed Shifts (cross-shift supported if times don&apos;t overlap)
                              </label>
                              <div className="flex flex-wrap gap-1.5">
                                {input.shifts.map((sh) => {
                                  const on = t.allowedShiftIds.includes(sh.id);
                                  return (
                                    <button
                                      key={sh.id}
                                      type="button"
                                      onClick={() => toggleTeacherArray(t, 'allowedShiftIds', sh.id)}
                                      className={`min-h-[44px] rounded-md border px-2.5 py-1 text-xs font-medium sm:min-h-[32px] ${
                                        on
                                          ? 'border-primary bg-primary-soft text-primary'
                                          : 'border-secondary-border bg-secondary text-muted hover:bg-secondary-hover hover:text-ink'
                                      }`}
                                    >
                                      {sh.name}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>

                          {/* Guest Teacher Availability */}
                          <div className="rounded-lg border border-border bg-surface p-3">
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                              <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 text-xs font-semibold text-ink sm:min-h-0">
                                <input
                                  type="checkbox"
                                  checked={t.isGuest}
                                  onChange={(e) => toggleGuest(t, e.target.checked)}
                                  className="h-4 w-4 accent-[var(--color-primary)]"
                                />
                                <UserCheck className="h-3.5 w-3.5 text-badge-guest-fg" />
                                Guest / Visiting Teacher (limit days or times)
                              </label>
                              <label className="inline-flex items-center gap-1.5 text-xs text-muted">
                                Max consecutive periods:
                                <input
                                  type="number"
                                  min={1}
                                  max={8}
                                  value={t.maxConsecutivePeriods}
                                  onChange={(e) =>
                                    updateTeacher(t.id, {
                                      maxConsecutivePeriods: Number(e.target.value),
                                    })
                                  }
                                  className="min-h-[44px] w-16 rounded-lg border border-border bg-surface px-2 py-1 text-xs text-ink tabular-nums sm:min-h-0"
                                />
                              </label>
                            </div>

                            {t.isGuest && (
                              <div className="mt-3 space-y-2 border-t border-border pt-3">
                                <div className="text-[11px] text-muted">
                                  Choose available days and times. If a guest teacher&apos;s days are
                                  not adjacent, split classes automatically follow their days.
                                </div>
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                  {input.workingDays.map((day) => {
                                    const win = t.availability?.[day]?.[0];
                                    return (
                                      <div
                                        key={day}
                                        className={`rounded-lg border p-2.5 text-xs ${
                                          win
                                            ? 'border-primary/40 bg-primary-soft'
                                            : 'border-border bg-surface-subtle opacity-75'
                                        }`}
                                      >
                                        <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-2 font-semibold text-ink sm:min-h-0">
                                          <input
                                            type="checkbox"
                                            checked={Boolean(win)}
                                            onChange={() => toggleGuestDay(t, day)}
                                            className="h-4 w-4 accent-[var(--color-primary)]"
                                          />
                                          {DAY_LABELS[day]}
                                        </label>
                                        {win && (
                                          <div className="mt-1.5 flex items-center gap-1.5 tabular-nums">
                                            <input
                                              type="time"
                                              value={formatMinutes(win.startMin)}
                                              onChange={(e) =>
                                                updateGuestWindow(
                                                  t,
                                                  day,
                                                  'startMin',
                                                  parseTimeToMinutes(e.target.value),
                                                )
                                              }
                                              className="min-h-[40px] w-full rounded border border-border bg-surface px-1.5 py-0.5 text-[11px] sm:min-h-0"
                                            />
                                            <span className="text-muted">–</span>
                                            <input
                                              type="time"
                                              value={formatMinutes(win.endMin)}
                                              onChange={(e) =>
                                                updateGuestWindow(
                                                  t,
                                                  day,
                                                  'endMin',
                                                  parseTimeToMinutes(e.target.value),
                                                )
                                              }
                                              className="min-h-[40px] w-full rounded border border-border bg-surface px-1.5 py-0.5 text-[11px] sm:min-h-0"
                                            />
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
