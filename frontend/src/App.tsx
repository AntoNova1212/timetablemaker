import { useEffect, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Cloud,
  Home,
  Monitor,
  Moon,
  Sun,
} from 'lucide-react';
import type {
  BoardPreset,
  MasterPlacement,
  SolveResponse,
  TimetableInput,
} from './types/timetable';
import {
  deleteLocalProject,
  listLocalProjects,
  saveProjectLocally,
  type LocalProject,
} from './db/dexieDb';
import { getCurrentUser, isSupabaseConfigured, migrateAndSyncProject } from './db/supabaseSync';
import {
  autoAssignTeachersApi,
  fetchSample30x45,
  solveTimetableApi,
} from './api/solverApi';
import { createStarterTimetable } from './presets/boardPresets';
import { useTheme, type ThemePreference } from './hooks/useTheme';
import { LandingHero } from './features/landing/LandingHero';
import { SchoolSetupStep } from './features/wizard/SchoolSetupStep';
import { TeachersStep } from './features/wizard/TeachersStep';
import { ClassesSubjectsStep } from './features/wizard/ClassesSubjectsStep';
import { TimetableEditor } from './features/editor/TimetableEditor';
import { CloudSyncModal } from './features/auth/CloudSyncModal';
import type { DiagnosticFixAction } from './engine/friendlyDiagnostics';

type WizardStep = 1 | 2 | 3 | 4;

const WIZARD_STEPS: Array<{ id: WizardStep; label: string; shortLabel: string }> = [
  { id: 1, label: 'School & Shifts', shortLabel: 'School' },
  { id: 2, label: 'Teachers', shortLabel: 'Teachers' },
  { id: 3, label: 'Classes & Sections', shortLabel: 'Classes' },
  { id: 4, label: 'Generate & Export', shortLabel: 'Generate' },
];

export function App() {
  const { preference, isDark, setPreference } = useTheme();
  const [savedProjects, setSavedProjects] = useState<LocalProject[]>([]);
  const [activeProject, setActiveProject] = useState<LocalProject | null>(null);
  const [step, setStep] = useState<WizardStep>(1);
  const [loadingSample, setLoadingSample] = useState(false);
  const [solving, setSolving] = useState(false);
  const [autoAssigning, setAutoAssigning] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [cloudModalOpen, setCloudModalOpen] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [teacherJumpFilter, setTeacherJumpFilter] = useState<{
    subjectId: string | null;
    grade: string | null;
  }>({ subjectId: null, grade: null });
  const [focusTeacherId, setFocusTeacherId] = useState<string | null>(null);
  const [focusSectionId, setFocusSectionId] = useState<string | null>(null);

  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    listLocalProjects().then(setSavedProjects).catch(() => {});
    if (isSupabaseConfigured) {
      getCurrentUser().then(setUser).catch(() => {});
    }
  }, []);

  // Debounced local IndexedDB auto-save whenever activeProject changes
  useEffect(() => {
    if (!activeProject) return;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(async () => {
      await saveProjectLocally(activeProject);
      const all = await listLocalProjects();
      setSavedProjects(all);
    }, 350);
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [activeProject]);

  const updateInput = (nextInput: TimetableInput) => {
    if (!activeProject) return;
    setActiveProject({
      ...activeProject,
      name: nextInput.schoolName || activeProject.name,
      input: nextInput,
      syncStatus: activeProject.cloudId ? 'dirty' : 'local_only',
    });
  };

  const handleStartBoard = (board: BoardPreset) => {
    setBannerError(null);
    const input = createStarterTimetable(board);
    const proj: LocalProject = {
      id: `proj_${Date.now()}`,
      name: input.schoolName,
      logoDataUrl: null,
      input,
      placements: [],
      lastSolveResponse: null,
      syncStatus: 'local_only',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    setActiveProject(proj);
    setStep(1);
  };

  const handleLoadSample30x45 = async (halfDaySaturday: boolean) => {
    setLoadingSample(true);
    setBannerError(null);
    try {
      const sample = await fetchSample30x45(halfDaySaturday);
      const proj: LocalProject = {
        id: `sample_${Date.now()}`,
        name: sample.schoolName,
        logoDataUrl: null,
        input: sample,
        placements: [],
        lastSolveResponse: null,
        syncStatus: 'local_only',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      setActiveProject(proj);
      setStep(4);
      setSolving(true);
      const res = await solveTimetableApi(sample);
      setActiveProject((cur) =>
        cur
          ? {
              ...cur,
              placements: res.placements,
              lastSolveResponse: res,
            }
          : cur,
      );
    } catch (err) {
      setBannerError(
        err instanceof Error
          ? err.message
          : 'Could not reach the timetable generator service. Check that it is running.',
      );
    } finally {
      setLoadingSample(false);
      setSolving(false);
    }
  };

  const handleAutoAssign = async () => {
    if (!activeProject) return;
    setAutoAssigning(true);
    setBannerError(null);
    try {
      const res = await autoAssignTeachersApi(activeProject.input);
      updateInput({ ...activeProject.input, requirements: res.requirements });
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Auto-assign failed.');
    } finally {
      setAutoAssigning(false);
    }
  };

  const handleGenerate = async (keepLocks: boolean) => {
    if (!activeProject) return;
    setSolving(true);
    setBannerError(null);
    try {
      const locked = keepLocks
        ? activeProject.placements.filter((p) => p.isLocked)
        : [];
      const payload: TimetableInput = {
        ...activeProject.input,
        lockedPlacements: locked,
      };
      const res: SolveResponse = await solveTimetableApi(payload);
      const nextProj: LocalProject = {
        ...activeProject,
        input: payload,
        placements: res.placements,
        lastSolveResponse: res,
        syncStatus: activeProject.cloudId ? 'dirty' : 'local_only',
      };
      setActiveProject(nextProj);
      if (user && isSupabaseConfigured) {
        migrateAndSyncProject(nextProj, user)
          .then(setActiveProject)
          .catch(() => {});
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Timetable generation failed.');
    } finally {
      setSolving(false);
    }
  };

  const handlePlacementsChange = (next: MasterPlacement[]) => {
    if (!activeProject) return;
    setActiveProject({
      ...activeProject,
      placements: next,
      syncStatus: activeProject.cloudId ? 'dirty' : 'local_only',
    });
  };

  const handleNavigateToFix = (action: DiagnosticFixAction) => {
    if (action.teacherId) setFocusTeacherId(action.teacherId);
    if (action.sectionId) setFocusSectionId(action.sectionId);
    if (action.subjectId || action.grade) {
      setTeacherJumpFilter({
        subjectId: action.subjectId ?? null,
        grade: action.grade ?? null,
      });
    }
    setStep(action.targetStep);
  };

  const cycleThemeNext = () => {
    const order: ThemePreference[] = ['light', 'dark', 'system'];
    const idx = order.indexOf(preference);
    setPreference(order[(idx + 1) % order.length]);
  };

  const MobileThemeIcon =
    preference === 'light' ? Sun : preference === 'dark' ? Moon : Monitor;

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-bg text-ink">
      {/* Clean Flat Top Navbar */}
      <header className="sticky top-0 z-30 border-b border-border bg-surface">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-2.5 sm:gap-4 sm:px-6 sm:py-3">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => setActiveProject(null)}
              className="flex min-h-[44px] items-center gap-2 text-left sm:min-h-0 sm:gap-2.5"
            >
              <img src="/favicon.svg" alt="Slotify" className="h-7 w-7 shrink-0 rounded-lg" />
              <div className="min-w-0">
                <div className="text-sm font-bold tracking-tight text-ink">Slotify</div>
                <div className="hidden text-[11px] leading-none text-muted sm:block">
                  School Timetable Generator
                </div>
              </div>
            </button>

            {activeProject && (
              <div className="hidden min-w-0 items-center gap-2 border-l border-border pl-3 text-xs text-muted lg:flex">
                <span className="max-w-[200px] truncate font-medium text-ink">
                  {activeProject.input.schoolName}
                </span>
                <span className="shrink-0 whitespace-nowrap rounded bg-surface-subtle px-1.5 py-0.5 text-[10px] font-medium">
                  {activeProject.input.boardPreset}
                </span>
                <span className="hidden shrink-0 whitespace-nowrap text-[11px] text-accent xl:inline">
                  Saved locally
                </span>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {activeProject && (
              <button
                type="button"
                onClick={() => setActiveProject(null)}
                aria-label="Home and drafts"
                className="btn-secondary px-2.5 sm:px-3"
              >
                <Home className="h-4 w-4 text-muted sm:h-3.5 sm:w-3.5" />
                <span className="hidden sm:inline">Drafts</span>
              </button>
            )}

            {/* Mobile single-tap Theme Cycle (>= 44px tap target, fits 360px cleanly) */}
            <button
              type="button"
              onClick={cycleThemeNext}
              aria-label={`Switch theme (current: ${preference})`}
              title={`Theme: ${preference} (tap to switch)`}
              className="btn-secondary px-2.5 sm:hidden"
            >
              <MobileThemeIcon className="h-4 w-4 text-ink" />
            </button>

            {/* Desktop/Tablet Theme Segmented Control: Light / System / Dark */}
            <div
              role="group"
              aria-label="Theme preference"
              className="hidden items-center rounded-md border border-border bg-surface-subtle p-0.5 sm:inline-flex"
            >
              {(
                [
                  ['light', Sun, 'Light'],
                  ['system', Monitor, 'System'],
                  ['dark', Moon, 'Dark'],
                ] as const
              ).map(([mode, Icon, label]) => (
                <button
                  key={mode}
                  type="button"
                  title={`${label} theme`}
                  aria-label={`${label} theme`}
                  onClick={() => setPreference(mode)}
                  className={`rounded p-1.5 transition ${
                    preference === mode
                      ? 'bg-surface text-primary shadow-card'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setCloudModalOpen(true)}
              className="btn-secondary px-3"
            >
              <Cloud className="h-4 w-4 text-primary sm:h-3.5 sm:w-3.5" />
              <span className="hidden sm:inline">{user ? 'Cloud Synced' : 'Sign in to Save'}</span>
              <span className="sm:hidden">{user ? 'Synced' : 'Save'}</span>
            </button>
          </div>
        </div>

        {/* 4-Step Teacher-First Wizard Stepper */}
        {activeProject && (
          <div className="border-t border-border bg-surface-subtle">
            <div className="mx-auto flex max-w-7xl flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:px-6">
              <ol className="grid grid-cols-2 gap-1.5 sm:flex sm:items-center sm:gap-2">
                {WIZARD_STEPS.map((s) => {
                  const isCurrent = step === s.id;
                  const isPast = step > s.id;
                  return (
                    <li key={s.id} className="min-w-0">
                      <button
                        type="button"
                        onClick={() => setStep(s.id)}
                        className={`flex min-h-[44px] w-full items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium transition sm:min-h-[34px] sm:w-auto sm:justify-start sm:py-1.5 ${
                          isCurrent
                            ? 'bg-primary text-primary-fg hover:bg-primary-hover'
                            : isPast
                              ? 'border border-secondary-border bg-secondary text-secondary-fg hover:bg-secondary-hover'
                              : 'border border-transparent text-muted hover:bg-secondary hover:text-ink'
                        }`}
                      >
                        <span
                          className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold tabular-nums ${
                            isCurrent
                              ? 'bg-white/20 text-primary-fg'
                              : isPast
                                ? 'bg-accent-soft text-accent'
                                : 'bg-border text-muted'
                          }`}
                        >
                          {isPast ? <Check className="h-2.5 w-2.5" /> : s.id}
                        </span>
                        <span className="truncate sm:hidden">{s.shortLabel}</span>
                        <span className="hidden whitespace-nowrap sm:inline">{s.label}</span>
                      </button>
                    </li>
                  );
                })}
              </ol>

              <div className="hidden items-center gap-2 sm:flex">
                {step > 1 && (
                  <button
                    type="button"
                    onClick={() => setStep((step - 1) as WizardStep)}
                    className="btn-secondary px-3 py-1.5"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" /> Back
                  </button>
                )}
                {step < 4 && (
                  <button
                    type="button"
                    onClick={() => setStep((step + 1) as WizardStep)}
                    className="btn-primary px-3.5 py-1.5"
                  >
                    Next <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-7xl px-3 py-4 sm:px-6 sm:py-6">
        {bannerError && (
          <div className="mb-4 flex flex-col gap-2 rounded-lg border border-danger-border bg-danger-soft px-4 py-3 text-xs font-medium text-danger sm:flex-row sm:items-center sm:justify-between">
            <span>{bannerError}</span>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="self-start underline sm:ml-4 sm:self-auto"
            >
              Dismiss
            </button>
          </div>
        )}

        {!activeProject ? (
          <LandingHero
            savedProjects={savedProjects}
            loadingSample={loadingSample}
            onStartBoard={handleStartBoard}
            onLoadSample30x45={handleLoadSample30x45}
            onOpenProject={(proj) => {
              setActiveProject(proj);
              setStep(proj.placements.length > 0 ? 4 : 1);
            }}
            onDeleteProject={async (id) => {
              await deleteLocalProject(id);
              setSavedProjects(await listLocalProjects());
            }}
          />
        ) : step === 1 ? (
          <SchoolSetupStep
            input={activeProject.input}
            logoDataUrl={activeProject.logoDataUrl ?? null}
            onChange={updateInput}
            onLogoChange={(url) => setActiveProject({ ...activeProject, logoDataUrl: url })}
          />
        ) : step === 2 ? (
          <TeachersStep
            input={activeProject.input}
            initialFilterSubjectId={teacherJumpFilter.subjectId}
            initialFilterGrade={teacherJumpFilter.grade}
            focusTeacherId={focusTeacherId}
            onClearInitialFilter={() => {
              setTeacherJumpFilter({ subjectId: null, grade: null });
              setFocusTeacherId(null);
            }}
            onChange={updateInput}
          />
        ) : step === 3 ? (
          <ClassesSubjectsStep
            input={activeProject.input}
            autoAssigning={autoAssigning}
            focusSectionId={focusSectionId}
            onChange={updateInput}
            onAutoAssign={handleAutoAssign}
            onJumpToAddTeacher={(subjectId, grade) => {
              setFocusTeacherId(null);
              setTeacherJumpFilter({ subjectId, grade });
              setStep(2);
            }}
            onJumpToEditTeacher={(teacherId) => {
              setTeacherJumpFilter({ subjectId: null, grade: null });
              setFocusTeacherId(teacherId);
              setStep(2);
            }}
          />
        ) : (
          <TimetableEditor
            input={activeProject.input}
            placements={activeProject.placements}
            lastSolve={activeProject.lastSolveResponse ?? null}
            logoDataUrl={activeProject.logoDataUrl ?? null}
            isDark={isDark}
            solving={solving}
            onGenerate={handleGenerate}
            onPlacementsChange={handlePlacementsChange}
            onNavigateToFix={handleNavigateToFix}
          />
        )}

        {/* Mobile Bottom Step Navigation (>= 44px tap targets) */}
        {activeProject && step < 4 && (
          <div className="mt-6 flex flex-col gap-2 border-t border-border pt-4 sm:hidden">
            <button
              type="button"
              onClick={() => setStep((step + 1) as WizardStep)}
              className="btn-primary w-full"
            >
              Next: {WIZARD_STEPS[step].label} <ArrowRight className="h-4 w-4" />
            </button>
            {step > 1 && (
              <button
                type="button"
                onClick={() => setStep((step - 1) as WizardStep)}
                className="btn-secondary w-full"
              >
                <ArrowLeft className="h-4 w-4" /> Back to {WIZARD_STEPS[step - 2].label}
              </button>
            )}
          </div>
        )}
      </main>

      <CloudSyncModal
        open={cloudModalOpen}
        user={user}
        activeProject={activeProject}
        onClose={() => setCloudModalOpen(false)}
        onUserChanged={setUser}
        onProjectUpdated={setActiveProject}
      />
    </div>
  );
}

export default App;
