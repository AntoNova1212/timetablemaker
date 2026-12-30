import React, { useState } from 'react';
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  Clock,
  FolderOpen,
  Layers,
  Play,
  Trash2,
} from 'lucide-react';
import type { BoardPreset } from '../../types/timetable';
import type { LocalProject } from '../../db/dexieDb';
import { BOARD_PRESETS } from '../../presets/boardPresets';

interface Props {
  savedProjects: LocalProject[];
  loadingSample: boolean;
  onStartBoard: (board: BoardPreset) => void;
  onLoadSample30x45: (halfDaySaturday: boolean) => void;
  onOpenProject: (project: LocalProject) => void;
  onDeleteProject: (id: string) => void;
}

export const LandingHero: React.FC<Props> = ({
  savedProjects,
  loadingSample,
  onStartBoard,
  onLoadSample30x45,
  onOpenProject,
  onDeleteProject,
}) => {
  const [sampleHalfDaySat, setSampleHalfDaySat] = useState(true);

  return (
    <div className="mx-auto max-w-6xl space-y-6 py-4 sm:py-8">
      {/* Hero card */}
      <section className="rounded-lg border border-border bg-surface p-5 shadow-card sm:p-8">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-center lg:gap-8">
          <div className="min-w-0 space-y-4 lg:col-span-7">
            <div className="inline-flex items-center gap-2 rounded-md border border-border bg-primary-soft px-3 py-1 text-xs font-medium text-primary">
              <CalendarDays className="h-3.5 w-3.5 shrink-0" />
              <span>Daily-Master Timetable Generator for Indian Schools</span>
            </div>

            <h1 className="text-xl font-bold tracking-tight text-ink sm:text-3xl">
              Build clash-free CBSE, ICSE &amp; State Board master timetables in seconds.
            </h1>

            <p className="max-w-2xl text-sm leading-relaxed text-muted">
              Start immediately without an account. Configure shifts, half-day Saturdays, double-period
              labs, split-day activities (Art/PE), parallel 2nd language electives, and Class Teacher
              Period 1 — then export print-ready Master Grid PDF &amp; Excel sheets.
            </p>

            <div className="flex flex-col gap-2.5 pt-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
              <button
                type="button"
                onClick={() => onStartBoard('CBSE')}
                className="btn-primary w-full text-sm sm:w-auto"
              >
                New Timetable <ArrowRight className="h-4 w-4" />
              </button>

              <button
                type="button"
                disabled={loadingSample}
                onClick={() => onLoadSample30x45(sampleHalfDaySat)}
                className="btn-secondary w-full text-sm sm:w-auto"
              >
                <Play className="h-4 w-4 text-accent" />
                {loadingSample ? 'Loading 30×45 Sample…' : 'Try 30-Section × 45-Teacher Demo'}
              </button>

              <label className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-md border border-border bg-surface-subtle px-3 py-2 text-xs font-medium text-ink sm:min-h-[36px] sm:justify-start">
                <input
                  type="checkbox"
                  checked={sampleHalfDaySat}
                  onChange={(e) => setSampleHalfDaySat(e.target.checked)}
                  className="h-4 w-4 accent-[var(--color-primary)]"
                />
                Half-day Saturday
              </label>
            </div>
          </div>

          <div className="min-w-0 rounded-lg border border-border bg-surface-subtle p-4 lg:col-span-5">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">
              Built for Indian School Operations
            </div>
            <ul className="mt-3 space-y-2.5 text-xs text-ink">
              {[
                'One Master Grid per shift — sections as columns, Assembly/Periods/Lunch as rows.',
                'Solver picks contiguous split days (e.g. Mon–Wed / Thu–Sat) automatically.',
                'Double-period labs (2 consecutive periods, never crossing lunch).',
                'Same-grade equal weekly periods across sections, counting half-day Saturday.',
                'Drag-and-drop and touch tap-to-swap editing with zero double-booking.',
                'Drafts auto-save locally in your browser; sign in anytime for cloud backup.',
              ].map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Board presets */}
      <section className="space-y-3">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-sm font-semibold text-ink">Start from a Board Preset</h2>
          <span className="text-xs text-muted">All periods, breaks &amp; subjects are fully editable</span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {(['CBSE', 'ICSE', 'STATE'] as BoardPreset[]).map((board) => {
            const meta = BOARD_PRESETS[board];
            return (
              <button
                key={board}
                type="button"
                onClick={() => onStartBoard(board)}
                className="group flex min-h-[120px] flex-col justify-between rounded-lg border border-border bg-surface p-4 text-left shadow-card transition hover:border-primary"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink">{meta.name}</span>
                    <span className="shrink-0 rounded bg-primary-soft px-2 py-0.5 text-[11px] font-medium text-primary tabular-nums">
                      {meta.defaultWeekdayPeriods}P / day
                    </span>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-muted">{meta.tagline}</p>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-border pt-3 text-xs font-medium text-primary">
                  <span className="inline-flex items-center gap-1.5 text-muted tabular-nums">
                    <Clock className="h-3.5 w-3.5" />
                    {meta.defaultSaturdayPeriods > 0
                      ? `Mon–Fri + Sat ${meta.defaultSaturdayPeriods}P`
                      : 'Mon–Fri'}
                  </span>
                  <span className="inline-flex items-center gap-1 group-hover:underline">
                    Use preset <ArrowRight className="h-3.5 w-3.5" />
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Saved local drafts */}
      {savedProjects.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold text-ink">
              Saved Local Drafts ({savedProjects.length})
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {savedProjects.map((proj) => (
              <div
                key={proj.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface p-4 shadow-card"
              >
                <button
                  type="button"
                  onClick={() => onOpenProject(proj)}
                  className="min-h-[44px] min-w-0 flex-1 text-left"
                >
                  <div className="truncate text-sm font-semibold text-ink">
                    {proj.input.schoolName || proj.name}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Layers className="h-3 w-3" />
                      {proj.input.boardPreset}
                    </span>
                    <span>·</span>
                    <span>{proj.input.sections.length} sections</span>
                    <span>·</span>
                    <span>{proj.input.teachers.length} teachers</span>
                  </div>
                  <div className="mt-1 text-[11px] text-muted tabular-nums">
                    Updated {new Date(proj.updatedAt).toLocaleString()}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteProject(proj.id)}
                  title="Delete local draft"
                  aria-label="Delete local draft"
                  className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md text-muted hover:bg-danger-soft hover:text-danger sm:min-h-[36px] sm:min-w-[36px]"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
