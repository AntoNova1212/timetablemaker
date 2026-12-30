import React, { useEffect, useMemo, useState } from 'react';
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  GripVertical,
  Lock,
  Play,
  Redo2,
  RefreshCw,
  Table2,
  Undo2,
  Unlock,
  User,
  X,
} from 'lucide-react';
import type {
  DayOfWeek,
  MasterPlacement,
  Shift,
  SolveResponse,
  TimetableInput,
} from '../../types/timetable';
import {
  DAY_ORDER,
  computeFreeSlots,
  getEffectiveDays,
  getShiftActivePeriods,
  validateSchedule,
} from '../../engine/validator';
import {
  buildFriendlyDiagnostics,
  friendlyIssueMessage,
  type DiagnosticFixAction,
} from '../../engine/friendlyDiagnostics';
import { DAY_LABELS, formatDayList, formatMinutes } from '../../presets/boardPresets';
import { getSubjectCellStyle } from '../../hooks/useTheme';
import {
  exportMasterGridPdf,
  exportTeachersPdf,
  type PdfColorMode,
} from '../../exports/pdfExport';
import {
  exportMasterGridExcel,
  exportShiftMasterGridCsv,
  exportTeacherDailyCsv,
} from '../../exports/excelCsvExport';

interface Props {
  input: TimetableInput;
  placements: MasterPlacement[];
  lastSolve: SolveResponse | null;
  logoDataUrl: string | null;
  isDark: boolean;
  solving: boolean;
  onGenerate: (keepLocks: boolean) => void;
  onPlacementsChange: (next: MasterPlacement[]) => void;
  onNavigateToFix: (action: DiagnosticFixAction) => void;
}

interface SelectedMoveState {
  placement: MasterPlacement;
  sourceSectionId: string;
  label: string;
}

interface DraggableChipProps {
  id: string;
  placement: MasterPlacement;
  sectionId: string;
  title: string;
  subtitle: string;
  daysLabel?: string;
  colorHex: string;
  isDark: boolean;
  isTouchDevice: boolean;
  isSelectedForSwap: boolean;
  isContinuation?: boolean;
  isClassTeacherP1?: boolean;
  isGuestTeacher?: boolean;
  badgeText?: string;
  onSelectForSwap: () => void;
  onToggleLock: (plId: string) => void;
}

const DraggableChip: React.FC<DraggableChipProps> = ({
  id,
  placement,
  sectionId,
  title,
  subtitle,
  daysLabel,
  colorHex,
  isDark,
  isTouchDevice,
  isSelectedForSwap,
  isContinuation,
  isClassTeacherP1,
  isGuestTeacher,
  badgeText,
  onSelectForSwap,
  onToggleLock,
}) => {
  const dragDisabled = Boolean(placement.isLocked) || Boolean(isContinuation) || isTouchDevice;
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id,
    disabled: dragDisabled,
    data: { placement, sourceSectionId: sectionId },
  });

  const styleColors = getSubjectCellStyle(colorHex, isDark);

  return (
    <div
      ref={setNodeRef}
      onClick={(e) => {
        if (placement.isLocked || isContinuation) return;
        e.stopPropagation();
        onSelectForSwap();
      }}
      style={{
        backgroundColor: styleColors.backgroundColor,
        borderColor: styleColors.borderColor,
        borderLeftColor: styleColors.borderLeftColor,
        borderLeftWidth: '3px',
        transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
      }}
      className={`tt-cell group relative text-left ${
        isDragging ? 'z-30 opacity-90 shadow-elevated ring-2 ring-primary' : ''
      } ${isSelectedForSwap ? 'ring-2 ring-primary ring-offset-1 ring-offset-bg' : ''} ${
        isContinuation ? 'opacity-80' : ''
      } ${!placement.isLocked && !isContinuation ? 'cursor-pointer' : 'cursor-default'}`}
    >
      <div className="flex items-start justify-between gap-1.5">
        <div
          {...(!dragDisabled ? listeners : {})}
          {...(!dragDisabled ? attributes : {})}
          className={`flex min-w-0 flex-1 items-start gap-1 ${
            dragDisabled ? '' : 'cursor-grab active:cursor-grabbing'
          }`}
        >
          {!dragDisabled && (
            <GripVertical className="mt-0.5 hidden h-3 w-3 shrink-0 text-muted opacity-60 group-hover:opacity-100 sm:block" />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1 text-[11px] font-semibold leading-tight text-ink">
              <span className="truncate">{title}</span>
              {placement.blockSpan > 1 && (
                <span className="rounded bg-primary-soft px-1.5 py-0.5 text-[10px] font-medium leading-none text-primary">
                  2P
                </span>
              )}
              {isClassTeacherP1 && <span className="badge-ct">CT</span>}
              {isGuestTeacher && <span className="badge-guest">Guest</span>}
              {badgeText && (
                <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium leading-none text-accent">
                  {badgeText}
                </span>
              )}
            </div>
            <div className="mt-0.5 truncate text-[11px] leading-tight text-muted">
              {subtitle}
              {daysLabel ? ` · ${daysLabel}` : ''}
            </div>
          </div>
        </div>

        {!isContinuation && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleLock(placement.id);
            }}
            title={
              placement.streamSyncGroupId
                ? placement.isLocked
                  ? 'Unlock synchronized stream block'
                  : 'Lock synchronized stream block across all streams'
                : placement.isLocked
                  ? 'Unlock period'
                  : 'Lock period for regeneration'
            }
            aria-label={placement.isLocked ? 'Unlock period' : 'Lock period'}
            className={`flex min-h-[28px] min-w-[28px] shrink-0 items-center justify-center rounded transition ${
              placement.isLocked
                ? 'text-primary'
                : 'text-muted opacity-75 hover:text-ink sm:opacity-0 sm:group-hover:opacity-100'
            }`}
          >
            {placement.isLocked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
          </button>
        )}
      </div>
    </div>
  );
};

interface DroppableCellProps {
  id: string;
  children: React.ReactNode;
  hasWarning?: boolean;
  isSwapTarget?: boolean;
  onTapSwapTarget?: () => void;
}

const DroppableCell: React.FC<DroppableCellProps> = ({
  id,
  children,
  hasWarning,
  isSwapTarget,
  onTapSwapTarget,
}) => {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <td
      ref={setNodeRef}
      onClick={() => {
        if (isSwapTarget && onTapSwapTarget) onTapSwapTarget();
      }}
      className={`align-top border-b border-r border-border p-1.5 transition ${
        isOver
          ? 'bg-primary-soft ring-2 ring-inset ring-primary'
          : isSwapTarget
            ? 'cursor-pointer bg-primary-soft/60 ring-2 ring-inset ring-primary/70'
            : hasWarning
              ? 'bg-warning-soft/30'
              : 'bg-surface'
      }`}
    >
      <div className="min-h-[52px] space-y-1.5">{children}</div>
    </td>
  );
};

export const TimetableEditor: React.FC<Props> = ({
  input,
  placements,
  lastSolve,
  logoDataUrl,
  isDark,
  solving,
  onGenerate,
  onPlacementsChange,
  onNavigateToFix,
}) => {
  const [activeShiftId, setActiveShiftId] = useState<string>(input.shifts[0]?.id ?? '');
  const [activeTab, setActiveTab] = useState<'master' | 'teacher' | 'summary'>('master');
  const [selectedTeacherId, setSelectedTeacherId] = useState<string>(input.teachers[0]?.id ?? '');
  const [pdfColorMode, setPdfColorMode] = useState<PdfColorMode>('color');
  const [toast, setToast] = useState<{ kind: 'error' | 'warning' | 'ok'; text: string } | null>(
    null,
  );
  const [undoStack, setUndoStack] = useState<MasterPlacement[][]>([]);
  const [redoStack, setRedoStack] = useState<MasterPlacement[][]>([]);
  const [selectedMove, setSelectedMove] = useState<SelectedMoveState | null>(null);
  const [isTouchDevice, setIsTouchDevice] = useState<boolean>(false);

  // Detect touch/coarse pointer so scrolling on phones/tablets never drags cells by accident
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(pointer: coarse)');
    const sync = () => setIsTouchDevice(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const activeShift: Shift | undefined =
    input.shifts.find((s) => s.id === activeShiftId) ?? input.shifts[0];
  const shiftSections = useMemo(
    () => (activeShift ? input.sections.filter((s) => s.shiftId === activeShift.id) : []),
    [input.sections, activeShift],
  );
  const subjById = useMemo(
    () => Object.fromEntries(input.subjects.map((s) => [s.id, s])),
    [input.subjects],
  );
  const teacherById = useMemo(
    () => Object.fromEntries(input.teachers.map((t) => [t.id, t])),
    [input.teachers],
  );
  const secById = useMemo(
    () => Object.fromEntries(input.sections.map((s) => [s.id, s])),
    [input.sections],
  );
  const egById = useMemo(
    () => Object.fromEntries(input.electiveGroups.map((g) => [g.id, g])),
    [input.electiveGroups],
  );

  const liveValidation = useMemo(
    () => validateSchedule(input, placements),
    [input, placements],
  );
  const liveFreeSlots = useMemo(
    () => computeFreeSlots(input, placements),
    [input, placements],
  );
  const diagnostics = useMemo(
    () =>
      buildFriendlyDiagnostics({
        input,
        lastSolve,
        liveHardViolations: liveValidation.hardViolations,
        liveSoftWarnings: liveValidation.softWarnings,
        liveFreeSlots,
      }),
    [input, lastSolve, liveValidation, liveFreeSlots],
  );

  const lockedCount = useMemo(
    () => placements.filter((p) => p.isLocked).length,
    [placements],
  );

  const commitPlacements = (next: MasterPlacement[]) => {
    setUndoStack((prev) => [...prev.slice(-24), placements]);
    setRedoStack([]);
    setSelectedMove(null);
    onPlacementsChange(next);
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r, placements]);
    setSelectedMove(null);
    onPlacementsChange(prev);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((s) => [...s, placements]);
    setSelectedMove(null);
    onPlacementsChange(next);
  };

  const handleToggleLock = (plId: string) => {
    const target = placements.find((p) => p.id === plId);
    if (!target) return;
    const nextLocked = !target.isLocked;
    const ssg = target.streamSyncGroupId;
    const next = placements.map((p) => {
      if (p.id === plId || (ssg && p.streamSyncGroupId === ssg)) {
        return { ...p, isLocked: nextLocked };
      }
      return p;
    });
    if (selectedMove && selectedMove.placement.id === plId) {
      setSelectedMove(null);
    }
    onPlacementsChange(next);
    if (ssg) {
      setToast({
        kind: 'ok',
        text: nextLocked
          ? 'Locked synchronized stream block across all streams.'
          : 'Unlocked synchronized stream block across all streams.',
      });
    }
  };

  // Shared swap logic used by BOTH desktop drag-and-drop AND touch tap-to-select/tap-to-swap
  const executeSwap = (
    dragged: MasterPlacement,
    sourceSectionId: string,
    targetSectionId: string,
    targetPeriod: number,
  ) => {
    if (!activeShift) return;

    if (targetSectionId !== sourceSectionId) {
      setToast({
        kind: 'error',
        text: 'Swap periods within the same class column.',
      });
      return;
    }
    if (targetPeriod === dragged.periodNumber) {
      setSelectedMove(null);
      return;
    }

    const movingGroup = dragged.streamSyncGroupId
      ? placements.filter((p) => p.streamSyncGroupId === dragged.streamSyncGroupId)
      : [dragged];

    if (movingGroup.some((p) => p.isLocked)) {
      setToast({
        kind: 'error',
        text: 'Unlock this period (or stream block) before moving it.',
      });
      return;
    }

    const movingIds = new Set(movingGroup.map((p) => p.id));
    const affectedSections = new Set(movingGroup.flatMap((p) => p.sectionIds));
    const movingDays = new Set(movingGroup.flatMap((p) => p.days));
    const maxSpan = Math.max(...movingGroup.map((p) => p.blockSpan));
    const targetPeriods = new Set(Array.from({ length: maxSpan }, (_, i) => targetPeriod + i));

    const directDisplaced = placements.filter((pl) => {
      if (movingIds.has(pl.id) || pl.shiftId !== dragged.shiftId) return false;
      if (!pl.sectionIds.some((sid) => affectedSections.has(sid))) return false;
      const plPeriods = Array.from({ length: pl.blockSpan }, (_, i) => pl.periodNumber + i);
      if (!plPeriods.some((p) => targetPeriods.has(p))) return false;
      return pl.days.some((d) => movingDays.has(d));
    });

    const displacedStreamGroups = new Set(
      directDisplaced.map((d) => d.streamSyncGroupId).filter(Boolean) as string[],
    );
    const displaced = placements.filter(
      (pl) =>
        !movingIds.has(pl.id) &&
        (directDisplaced.some((d) => d.id === pl.id) ||
          (pl.streamSyncGroupId && displacedStreamGroups.has(pl.streamSyncGroupId))),
    );

    if (displaced.some((d) => d.isLocked)) {
      setToast({
        kind: 'error',
        text: 'Cannot move here because a locked period sits in that row. Unlock it first.',
      });
      return;
    }

    const displacedIds = new Set(displaced.map((d) => d.id));
    const candidate = placements.map((pl) => {
      if (movingIds.has(pl.id)) {
        return { ...pl, periodNumber: targetPeriod };
      }
      if (displacedIds.has(pl.id)) {
        return { ...pl, periodNumber: dragged.periodNumber };
      }
      return pl;
    });

    const { hardViolations, softWarnings } = validateSchedule(input, candidate);
    if (hardViolations.length > 0) {
      const friendly = friendlyIssueMessage(hardViolations[0], input);
      setToast({
        kind: 'error',
        text: `Move blocked: ${friendly.message}`,
      });
      return;
    }

    commitPlacements(candidate);
    if (softWarnings.length > liveValidation.softWarnings.length) {
      const newest = softWarnings[softWarnings.length - 1];
      const friendly = newest ? friendlyIssueMessage(newest, input) : null;
      setToast({
        kind: 'warning',
        text: `Moved with warning: ${friendly?.message || 'Added a schedule warning.'}`,
      });
    } else if (dragged.streamSyncGroupId) {
      const secNames = Array.from(affectedSections)
        .map((sid) => secById[sid]?.name || sid)
        .join(', ');
      setToast({
        kind: 'ok',
        text: `Moved synchronized stream block across ${secNames} to Period ${targetPeriod}.`,
      });
    } else if (dragged.electiveGroupId) {
      const secNames = dragged.sectionIds.map((sid) => secById[sid]?.name || sid).join(', ');
      setToast({
        kind: 'ok',
        text: `Moved combined group across ${secNames} to Period ${targetPeriod}.`,
      });
    } else {
      setToast({
        kind: 'ok',
        text: `Swapped to Period ${targetPeriod}.`,
      });
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over) return;
    const dragData = active.data.current as
      | { placement: MasterPlacement; sourceSectionId: string }
      | undefined;
    if (!dragData) return;
    const overId = String(over.id);
    if (!overId.startsWith('cell::')) return;
    const [, targetSectionId, targetPeriodStr] = overId.split('::');
    executeSwap(
      dragData.placement,
      dragData.sourceSectionId,
      targetSectionId,
      Number(targetPeriodStr),
    );
  };

  // Index placements by (sectionId, periodNumber) for active shift
  const cellIndex = useMemo(() => {
    const map = new Map<
      string,
      Array<{ placement: MasterPlacement; effDays: DayOfWeek[]; isCont: boolean }>
    >();
    if (!activeShift) return map;
    for (const pl of placements) {
      if (pl.shiftId !== activeShift.id) continue;
      const effDays = getEffectiveDays(
        activeShift,
        input.workingDays,
        pl.days,
        pl.periodNumber,
        pl.blockSpan,
      );
      if (effDays.length === 0) continue;
      for (const sid of pl.sectionIds) {
        for (let offset = 0; offset < pl.blockSpan; offset++) {
          const p = pl.periodNumber + offset;
          const key = `${sid}__${p}`;
          const arr = map.get(key) ?? [];
          arr.push({ placement: pl, effDays, isCont: offset > 0 });
          map.set(key, arr);
        }
      }
    }
    return map;
  }, [placements, activeShift, input.workingDays]);

  const hasHalfSat =
    activeShift !== undefined &&
    input.workingDays.includes('SAT') &&
    activeShift.saturdayPeriods > 0 &&
    activeShift.saturdayPeriods < activeShift.weekdayPeriods;

  const selectedTeacher =
    input.teachers.find((t) => t.id === selectedTeacherId) ?? input.teachers[0] ?? null;

  const teacherViewData = useMemo(() => {
    if (!selectedTeacher) return null;
    const shiftsUsed = input.shifts.filter(
      (sh) =>
        selectedTeacher.allowedShiftIds.length === 0 ||
        selectedTeacher.allowedShiftIds.includes(sh.id),
    );
    const cells = new Map<string, { label: string; color: string; isDouble: boolean }>();
    const dayTotals: Record<string, number> = {};
    let weeklyTotal = 0;

    for (const pl of placements) {
      if (!pl.teacherIds.includes(selectedTeacher.id)) continue;
      const sh = input.shifts.find((s) => s.id === pl.shiftId);
      if (!sh) continue;
      const eff = getEffectiveDays(sh, input.workingDays, pl.days, pl.periodNumber, pl.blockSpan);
      let label = '';
      let color = '#bfdbfe';
      if (pl.electiveGroupId) {
        const eg = egById[pl.electiveGroupId];
        const opt = eg?.options.find((o) => o.teacherId === selectedTeacher.id);
        const subj = opt ? subjById[opt.subjectId] : undefined;
        label = `${pl.sectionIds.map((sid) => secById[sid]?.name || sid).join('/')} · ${subj?.shortCode || 'Combined'}`;
        color = subj?.color || '#99f6e4';
      } else {
        const subj = subjById[pl.subjectIds[0]];
        label = `${secById[pl.sectionIds[0]]?.name || pl.sectionIds[0]} · ${subj?.shortCode || pl.subjectIds[0]}`;
        color = subj?.color || '#bfdbfe';
      }

      for (const d of eff) {
        dayTotals[d] = (dayTotals[d] || 0) + pl.blockSpan;
        weeklyTotal += pl.blockSpan;
        for (let p = pl.periodNumber; p < pl.periodNumber + pl.blockSpan; p++) {
          cells.set(`${pl.shiftId}__${p}__${d}`, { label, color, isDouble: pl.blockSpan > 1 });
        }
      }
    }
    return { shiftsUsed, cells, dayTotals, weeklyTotal };
  }, [selectedTeacher, input.shifts, input.workingDays, placements, egById, subjById, secById]);

  const subjectSummaries = lastSolve?.subjectSummaries ?? [];

  return (
    <div className="space-y-4">
      {/* Top Action & Export Toolbar (stacks cleanly on small screens) */}
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3.5 shadow-card sm:p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <button
            type="button"
            disabled={solving}
            onClick={() => onGenerate(false)}
            className="btn-primary w-full sm:w-auto"
          >
            <Play className="h-3.5 w-3.5" />
            {solving ? 'Generating…' : placements.length > 0 ? 'Regenerate All' : 'Generate Timetable'}
          </button>

          {placements.length > 0 && lockedCount > 0 && (
            <button
              type="button"
              disabled={solving}
              onClick={() => onGenerate(true)}
              className="btn-secondary w-full sm:w-auto"
            >
              <RefreshCw className="h-3.5 w-3.5 text-accent" />
              Regenerate Unlocked ({lockedCount} locked)
            </button>
          )}

          {placements.length > 0 && (
            <div className="flex items-center gap-1.5 sm:border-l sm:border-border sm:pl-2">
              <button
                type="button"
                disabled={undoStack.length === 0}
                onClick={handleUndo}
                title="Undo"
                aria-label="Undo"
                className="btn-secondary flex-1 px-2.5 sm:flex-none"
              >
                <Undo2 className="h-3.5 w-3.5" />
                <span className="sm:hidden">Undo</span>
              </button>
              <button
                type="button"
                disabled={redoStack.length === 0}
                onClick={handleRedo}
                title="Redo"
                aria-label="Redo"
                className="btn-secondary flex-1 px-2.5 sm:flex-none"
              >
                <Redo2 className="h-3.5 w-3.5" />
                <span className="sm:hidden">Redo</span>
              </button>
            </div>
          )}
        </div>

        {/* Export Controls (Always Light Mode for Print) */}
        {placements.length > 0 && (
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
            <select
              value={pdfColorMode}
              onChange={(e) => setPdfColorMode(e.target.value as PdfColorMode)}
              aria-label="PDF print style"
              className="col-span-2 min-h-[44px] rounded-md border border-secondary-border bg-secondary px-3 py-1.5 text-xs text-secondary-fg sm:col-span-1 sm:min-h-[36px]"
            >
              <option value="color">PDF: Soft Color (Light)</option>
              <option value="bw">PDF: B&amp;W Print</option>
            </select>

            <button
              type="button"
              onClick={() =>
                exportMasterGridPdf(
                  input,
                  placements,
                  input.shifts.map((s) => s.id),
                  { colorMode: pdfColorMode, logoDataUrl },
                )
              }
              className="btn-secondary px-3"
            >
              <FileText className="h-3.5 w-3.5 text-primary" /> Master PDF
            </button>

            <button
              type="button"
              onClick={() =>
                exportTeachersPdf(
                  input,
                  placements,
                  input.teachers.map((t) => t.id),
                  { colorMode: pdfColorMode, logoDataUrl },
                )
              }
              className="btn-secondary px-3"
            >
              <User className="h-3.5 w-3.5 text-primary" /> Teachers PDF
            </button>

            <button
              type="button"
              onClick={() => exportMasterGridExcel(input, placements, true)}
              className="btn-secondary px-3"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-accent" /> Excel
            </button>

            {activeShift && (
              <button
                type="button"
                onClick={() => exportShiftMasterGridCsv(input, placements, activeShift.id)}
                className="btn-secondary px-3"
              >
                <Download className="h-3.5 w-3.5 text-muted" /> CSV
              </button>
            )}
          </div>
        )}
      </div>

      {/* Status Metrics Strip */}
      {lastSolve && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-lg border border-border bg-surface p-3 shadow-card">
            <div className="text-[11px] font-medium text-muted">Result</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-sm font-semibold text-ink">
              {diagnostics.mustFixCount === 0 ? (
                <CheckCircle2 className="h-4 w-4 text-accent" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-danger" />
              )}
              <span>
                {lastSolve.timedOut
                  ? 'Timed out'
                  : diagnostics.mustFixCount === 0
                    ? 'Ready'
                    : 'Needs attention'}
              </span>
              <span className="text-xs font-normal text-muted tabular-nums">
                ({(lastSolve.metrics.solveTimeMs / 1000).toFixed(2)}s)
              </span>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-surface p-3 shadow-card">
            <div className="text-[11px] font-medium text-muted">Periods Placed</div>
            <div className="mt-1 text-sm font-semibold text-ink tabular-nums">
              {lastSolve.metrics.totalBlocksPlaced} / {lastSolve.metrics.totalBlocksRequested}{' '}
              <span className="text-xs font-normal text-muted">
                ({lastSolve.metrics.placementRatePct}%)
              </span>
            </div>
          </div>

          <div className="rounded-lg border border-border bg-surface p-3 shadow-card">
            <div className="text-[11px] font-medium text-muted">Must Fix</div>
            <div
              className={`mt-1 text-sm font-semibold tabular-nums ${
                diagnostics.mustFixCount === 0 ? 'text-accent' : 'text-danger'
              }`}
            >
              {diagnostics.mustFixCount}
            </div>
          </div>

          <div className="rounded-lg border border-border bg-surface p-3 shadow-card">
            <div className="text-[11px] font-medium text-muted">Warnings</div>
            <div
              className={`mt-1 text-sm font-semibold tabular-nums ${
                diagnostics.warningCount === 0 ? 'text-ink' : 'text-warning'
              }`}
            >
              {diagnostics.warningCount}
            </div>
          </div>

          <div className="col-span-2 rounded-lg border border-border bg-surface p-3 shadow-card sm:col-span-1">
            <div className="text-[11px] font-medium text-muted">Free Periods</div>
            <div
              className={`mt-1 text-sm font-semibold tabular-nums ${
                liveFreeSlots.length === 0 ? 'text-ink' : 'text-warning'
              }`}
            >
              {liveFreeSlots.reduce((acc, fs) => acc + fs.freeDays.length, 0)}
            </div>
          </div>
        </div>
      )}

      {/* Plain-Language Grouped Diagnostics: MUST FIX separated clearly from WARNINGS (stacked on small screens) */}
      {(diagnostics.mustFixCount > 0 || diagnostics.warningCount > 0) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {diagnostics.mustFixCount > 0 && (
            <div className="rounded-lg border border-danger-border bg-danger-soft p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-danger">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>Must Fix ({diagnostics.mustFixCount})</span>
              </div>
              <div className="mt-3 space-y-3">
                {diagnostics.mustFix.map((group) => (
                  <div key={group.category} className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-danger/90">
                      {group.category} ({group.items.length})
                    </div>
                    {group.items.slice(0, 5).map((item) => (
                      <div
                        key={item.id}
                        className="flex flex-col gap-2 rounded-lg border border-danger-border/60 bg-surface p-3 text-xs text-ink sm:flex-row sm:items-center sm:justify-between"
                      >
                        <span className="flex-1 leading-relaxed">{item.message}</span>
                        {item.action && (
                          <button
                            type="button"
                            onClick={() => onNavigateToFix(item.action!)}
                            className="btn-primary w-full shrink-0 px-3 py-1.5 text-[11px] sm:w-auto"
                          >
                            {item.action.label} <ArrowRight className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                    {group.items.length > 5 && (
                      <div className="text-[11px] text-danger">
                        +{group.items.length - 5} more in {group.category} (see Weekly Totals &amp;
                        Issues tab)
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {diagnostics.warningCount > 0 && (
            <div
              className={`rounded-lg border border-warning-border bg-warning-soft p-4 ${
                diagnostics.mustFixCount === 0 ? 'lg:col-span-2' : ''
              }`}
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-warning">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>Warnings ({diagnostics.warningCount})</span>
              </div>
              <div className="mt-3 space-y-3">
                {diagnostics.warnings.map((group) => (
                  <div key={group.category} className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-warning">
                      {group.category} ({group.items.length})
                    </div>
                    {group.items.slice(0, 3).map((item) => (
                      <div
                        key={item.id}
                        className="flex flex-col gap-2 rounded-lg border border-warning-border/60 bg-surface p-3 text-xs text-ink sm:flex-row sm:items-center sm:justify-between"
                      >
                        <span className="flex-1 leading-relaxed">{item.message}</span>
                        {item.action && (
                          <button
                            type="button"
                            onClick={() => onNavigateToFix(item.action!)}
                            className="btn-secondary w-full shrink-0 px-3 py-1.5 text-[11px] sm:w-auto"
                          >
                            {item.action.label} <ArrowRight className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                    {group.items.length > 3 && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('summary')}
                        className="min-h-[36px] text-[11px] font-medium text-warning underline sm:min-h-0"
                      >
                        View all {group.items.length} {group.category.toLowerCase()} warnings
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Feedback Toast */}
      {toast && (
        <div
          className={`flex flex-col gap-2 rounded-lg border px-4 py-2.5 text-xs font-medium sm:flex-row sm:items-center sm:justify-between ${
            toast.kind === 'error'
              ? 'border-danger-border bg-danger-soft text-danger'
              : toast.kind === 'warning'
                ? 'border-warning-border bg-warning-soft text-warning'
                : 'border-border bg-accent-soft text-accent'
          }`}
        >
          <span className="flex items-center gap-2">
            {toast.kind === 'error' ? (
              <AlertCircle className="h-4 w-4 shrink-0" />
            ) : toast.kind === 'warning' ? (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            )}
            {toast.text}
          </span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="self-start text-[11px] underline sm:ml-4 sm:self-auto"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Empty state before first generation */}
      {placements.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-surface p-10 text-center sm:p-12">
          <Table2 className="mx-auto h-8 w-8 text-muted" />
          <h3 className="mt-3 text-sm font-semibold text-ink">Ready to Generate Master Grid</h3>
          <p className="mx-auto mt-1 max-w-md text-xs text-muted">
            Click <strong>Generate Timetable</strong> above to schedule{' '}
            <span className="font-medium text-ink tabular-nums">{input.sections.length}</span>{' '}
            sections and{' '}
            <span className="font-medium text-ink tabular-nums">{input.teachers.length}</span>{' '}
            teachers.
          </p>
        </div>
      ) : (
        <>
          {/* View Tabs + Shift Switcher (stacked on small screens) */}
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="grid grid-cols-3 rounded-lg border border-border bg-surface p-1 text-xs font-medium sm:inline-flex">
              {(
                [
                  ['master', 'Master Grid'],
                  ['teacher', 'Teacher-Wise'],
                  ['summary', 'Totals & Issues'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`min-h-[40px] rounded-md px-2.5 py-1.5 text-center transition sm:min-h-[34px] sm:px-3 ${
                    activeTab === key
                      ? 'bg-primary text-primary-fg'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {activeTab === 'master' && input.shifts.length > 1 && (
              <div className="flex flex-wrap gap-1 rounded-lg border border-border bg-surface p-1 text-xs font-medium">
                {input.shifts.map((sh) => (
                  <button
                    key={sh.id}
                    type="button"
                    onClick={() => {
                      setActiveShiftId(sh.id);
                      setSelectedMove(null);
                    }}
                    className={`min-h-[40px] flex-1 rounded-md px-3 py-1.5 transition sm:min-h-[34px] sm:flex-none ${
                      activeShift?.id === sh.id
                        ? 'bg-primary-soft font-semibold text-primary'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    {sh.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* TAB 1: MASTER GRID WITH STICKY HEADERS + DRAG-AND-DROP + TOUCH TAP-TO-SWAP */}
          {activeTab === 'master' && activeShift && (
            <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-card">
              <div className="flex flex-col gap-1 border-b border-border bg-surface-subtle px-4 py-2.5 text-xs text-muted sm:flex-row sm:items-center sm:justify-between">
                <span>
                  <strong className="text-ink">{activeShift.name}</strong> ·{' '}
                  {isTouchDevice
                    ? 'Tap a period to select it, then tap another period in the same class column to swap.'
                    : 'Drag vertically (or tap to select, then tap target) within a class column to swap periods.'}
                </span>
                <span className="shrink-0 tabular-nums">
                  {hasHalfSat
                    ? `Half-Day Saturday: P1–P${activeShift.saturdayPeriods}`
                    : input.workingDays.join(', ')}
                </span>
              </div>

              {/* Active Tap-to-Swap Selection Banner */}
              {selectedMove && (
                <div className="flex flex-col gap-2 border-b border-primary/40 bg-primary-soft px-4 py-2.5 text-xs text-ink sm:flex-row sm:items-center sm:justify-between">
                  <span className="flex items-center gap-2 font-medium">
                    <ArrowLeftRight className="h-4 w-4 shrink-0 text-primary" />
                    <span>
                      Selected <strong>{selectedMove.label}</strong> in{' '}
                      <strong>{secById[selectedMove.sourceSectionId]?.name}</strong> (P
                      {selectedMove.placement.periodNumber}). Tap another period in{' '}
                      <strong>{secById[selectedMove.sourceSectionId]?.name}</strong> to swap.
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedMove(null)}
                    className="btn-secondary w-full shrink-0 px-3 py-1 sm:w-auto"
                  >
                    <X className="h-3.5 w-3.5" /> Cancel
                  </button>
                </div>
              )}

              <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
                <div className="max-h-[72vh] overflow-x-auto overflow-y-auto">
                  <table className="w-full border-separate border-spacing-0 text-xs">
                    <thead>
                      <tr>
                        <th className="sticky left-0 top-0 z-30 min-w-[108px] border-b border-r border-border bg-surface-subtle px-3 py-2.5 text-left font-semibold text-ink sm:min-w-[128px]">
                          Period / Time
                        </th>
                        {shiftSections.map((sec) => {
                          const ct = sec.classTeacherId ? teacherById[sec.classTeacherId] : null;
                          return (
                            <th
                              key={sec.id}
                              className="sticky top-0 z-20 min-w-[148px] border-b border-r border-border bg-surface-subtle px-2.5 py-2 text-center font-semibold text-ink sm:min-w-[160px]"
                            >
                              <div className="flex items-center justify-center gap-1.5">
                                <span>{sec.name}</span>
                              </div>
                              {sec.streamName ? (
                                <div className="mt-1 text-[10px] font-medium text-primary">
                                  {sec.streamName}
                                </div>
                              ) : ct ? (
                                <div className="mt-1 flex justify-center">
                                  <span className="badge-ct">CT: {ct.shortCode}</span>
                                </div>
                              ) : null}
                            </th>
                          );
                        })}
                      </tr>
                    </thead>

                    <tbody>
                      {activeShift.slots.map((slot) => {
                        const timeStr = `${formatMinutes(slot.startMin)}–${formatMinutes(slot.endMin)}`;

                        if (slot.kind === 'LUNCH') {
                          return (
                            <tr key={slot.index}>
                              <td className="sticky left-0 z-10 border-b border-r border-border bg-surface-subtle px-3 py-2 align-middle">
                                <div className="font-semibold text-ink">{slot.label}</div>
                                <div className="text-[10px] text-muted tabular-nums">{timeStr}</div>
                              </td>
                              <td
                                colSpan={shiftSections.length}
                                className="border-b border-border bg-surface px-2 py-1.5"
                              >
                                <div className="rounded-md bg-lunch py-2 text-sm font-semibold tracking-wide text-lunch-fg">
                                  <div className="sticky left-[116px] inline-block w-[calc(100vw-148px)] max-w-[1060px] px-2 text-center sm:left-[136px]">
                                    {slot.label} ({timeStr})
                                  </div>
                                </div>
                              </td>
                            </tr>
                          );
                        }

                        if (slot.kind !== 'PERIOD') {
                          return (
                            <tr key={slot.index} className="bg-surface-subtle">
                              <td className="sticky left-0 z-10 border-b border-r border-border bg-surface-subtle px-3 py-2 font-semibold text-muted">
                                <div>{slot.label}</div>
                                <div className="text-[10px] font-normal tabular-nums">{timeStr}</div>
                              </td>
                              <td
                                colSpan={shiftSections.length}
                                className="border-b border-border bg-surface-subtle px-2 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted"
                              >
                                <div className="sticky left-[116px] inline-block w-[calc(100vw-148px)] max-w-[1060px] px-2 text-center sm:left-[136px]">
                                  {slot.label} ({timeStr})
                                </div>
                              </td>
                            </tr>
                          );
                        }

                        const pnum = slot.periodNumber ?? slot.index;
                        const isSatP = hasHalfSat && pnum <= activeShift.saturdayPeriods;
                        const activeDaysAtP = input.workingDays.filter(
                          (d) => pnum <= getShiftActivePeriods(activeShift, d, input.workingDays),
                        );

                        return (
                          <tr key={slot.index}>
                            <td className="sticky left-0 z-10 border-b border-r border-border bg-surface px-3 py-2 align-top">
                              <div className="flex items-center gap-1.5 font-semibold text-ink">
                                <span>{slot.label}</span>
                                {isSatP && (
                                  <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium leading-none text-accent">
                                    Sat
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[11px] text-muted tabular-nums">
                                {timeStr}
                              </div>
                            </td>

                            {shiftSections.map((sec) => {
                              const items = cellIndex.get(`${sec.id}__${pnum}`) ?? [];
                              const covered = new Set<DayOfWeek>();
                              for (const it of items) for (const d of it.effDays) covered.add(d);
                              const missing = activeDaysAtP.filter((d) => !covered.has(d));

                              const sortedItems = [...items].sort(
                                (a, b) =>
                                  (DAY_ORDER[a.effDays[0]] ?? 99) - (DAY_ORDER[b.effDays[0]] ?? 99),
                              );

                              const isSwapTarget =
                                selectedMove !== null &&
                                selectedMove.sourceSectionId === sec.id &&
                                selectedMove.placement.periodNumber !== pnum;

                              return (
                                <DroppableCell
                                  key={`${sec.id}_${pnum}`}
                                  id={`cell::${sec.id}::${pnum}`}
                                  hasWarning={missing.length > 0}
                                  isSwapTarget={isSwapTarget}
                                  onTapSwapTarget={() => {
                                    if (selectedMove) {
                                      executeSwap(
                                        selectedMove.placement,
                                        selectedMove.sourceSectionId,
                                        sec.id,
                                        pnum,
                                      );
                                    }
                                  }}
                                >
                                  {sortedItems.map(({ placement, effDays, isCont }) => {
                                    const isSplit =
                                      effDays.length < activeDaysAtP.length || sortedItems.length > 1;
                                    let title = '';
                                    let subtitle = '';
                                    let colorHex = '#bfdbfe';
                                    let badgeText: string | undefined;

                                    const isGuestTeacher = placement.teacherIds.some(
                                      (tid) => teacherById[tid]?.isGuest,
                                    );
                                    const isClassTeacherP1 =
                                      pnum === 1 &&
                                      Boolean(sec.classTeacherId) &&
                                      placement.teacherIds.includes(sec.classTeacherId!);

                                    if (placement.electiveGroupId) {
                                      const eg = egById[placement.electiveGroupId];
                                      const codes = placement.subjectIds
                                        .map((s) => subjById[s]?.shortCode || s)
                                        .join('/');
                                      const tCodes = placement.teacherIds
                                        .map((t) => teacherById[t]?.shortCode || t)
                                        .join('/');
                                      title = codes;
                                      subtitle = tCodes;
                                      colorHex = '#99f6e4';
                                      badgeText =
                                        eg?.groupKind === 'COMMON_STREAM' ? 'Combined' : 'Elec';
                                    } else {
                                      const subj = subjById[placement.subjectIds[0]];
                                      const t = placement.teacherIds[0]
                                        ? teacherById[placement.teacherIds[0]]
                                        : undefined;
                                      title = subj?.shortCode || placement.subjectIds[0];
                                      subtitle = isCont
                                        ? `↳ ${t?.shortCode || ''}`
                                        : t?.shortCode || '-';
                                      colorHex = subj?.color || '#bfdbfe';
                                      if (placement.streamSyncGroupId) badgeText = 'Stream';
                                    }

                                    const isSelectedForSwap =
                                      selectedMove?.placement.id === placement.id &&
                                      selectedMove?.sourceSectionId === sec.id;

                                    return (
                                      <DraggableChip
                                        key={`${placement.id}_${sec.id}_${pnum}`}
                                        id={`pl::${placement.id}::${sec.id}::${pnum}`}
                                        placement={placement}
                                        sectionId={sec.id}
                                        title={title}
                                        subtitle={subtitle}
                                        daysLabel={isSplit ? formatDayList(effDays) : undefined}
                                        colorHex={colorHex}
                                        isDark={isDark}
                                        isTouchDevice={isTouchDevice}
                                        isSelectedForSwap={isSelectedForSwap}
                                        isContinuation={isCont}
                                        isClassTeacherP1={isClassTeacherP1}
                                        isGuestTeacher={isGuestTeacher}
                                        badgeText={badgeText}
                                        onSelectForSwap={() => {
                                          if (isSelectedForSwap) {
                                            setSelectedMove(null);
                                          } else if (
                                            selectedMove &&
                                            selectedMove.sourceSectionId === sec.id &&
                                            selectedMove.placement.periodNumber !== pnum
                                          ) {
                                            executeSwap(
                                              selectedMove.placement,
                                              selectedMove.sourceSectionId,
                                              sec.id,
                                              pnum,
                                            );
                                          } else {
                                            setSelectedMove({
                                              placement,
                                              sourceSectionId: sec.id,
                                              label: title,
                                            });
                                          }
                                        }}
                                        onToggleLock={handleToggleLock}
                                      />
                                    );
                                  })}

                                  {missing.length > 0 && (
                                    <div className="rounded-lg border border-dashed border-warning-border bg-warning-soft px-2 py-1.5 text-center text-[11px] font-medium text-warning">
                                      {items.length === 0
                                        ? 'Free'
                                        : `Free (${formatDayList(missing)})`}
                                    </div>
                                  )}
                                </DroppableCell>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </DndContext>
            </div>
          )}

          {/* TAB 2: TEACHER-WISE VIEW */}
          {activeTab === 'teacher' && selectedTeacher && teacherViewData && (
            <div className="space-y-4 rounded-lg border border-border bg-surface p-4 shadow-card sm:p-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
                  <select
                    value={selectedTeacher.id}
                    onChange={(e) => setSelectedTeacherId(e.target.value)}
                    className="min-h-[44px] w-full rounded-md border border-border bg-surface px-3 py-2 text-xs font-semibold text-ink sm:min-h-[36px] sm:w-auto"
                  >
                    {input.teachers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.shortCode}){t.isGuest ? ' [Guest]' : ''}
                      </option>
                    ))}
                  </select>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted tabular-nums">
                    {selectedTeacher.isGuest && <span className="badge-guest">Guest</span>}
                    <span>
                      Weekly Load:{' '}
                      <strong className="text-ink">
                        {teacherViewData.weeklyTotal} / {selectedTeacher.maxPeriodsPerWeek}
                      </strong>
                    </span>
                    <span>
                      · Max/day: <strong className="text-ink">{selectedTeacher.maxPeriodsPerDay}</strong>
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
                  <button
                    type="button"
                    onClick={() =>
                      exportTeachersPdf(input, placements, [selectedTeacher.id], {
                        colorMode: pdfColorMode,
                        logoDataUrl,
                      })
                    }
                    className="btn-secondary px-3"
                  >
                    <FileText className="h-3.5 w-3.5 text-primary" /> Teacher PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => exportTeacherDailyCsv(input, placements, selectedTeacher.id)}
                    className="btn-secondary px-3"
                  >
                    <Download className="h-3.5 w-3.5 text-muted" /> Teacher CSV
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-separate border-spacing-0 text-xs">
                  <thead>
                    <tr className="bg-surface-subtle">
                      <th className="sticky left-0 z-20 border-b border-r border-border bg-surface-subtle px-3 py-2 text-left font-semibold text-ink">
                        Shift / Period
                      </th>
                      <th className="border-b border-r border-border bg-surface-subtle px-3 py-2 text-left font-semibold text-ink">
                        Time
                      </th>
                      {input.workingDays.map((d) => (
                        <th
                          key={d}
                          className="min-w-[100px] border-b border-r border-border bg-surface-subtle px-3 py-2 text-center font-semibold text-ink"
                        >
                          {DAY_LABELS[d]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {teacherViewData.shiftsUsed.map((sh) =>
                      sh.slots
                        .filter((sl) => sl.kind === 'PERIOD')
                        .map((sl) => {
                          const pnum = sl.periodNumber ?? sl.index;
                          return (
                            <tr key={`${sh.id}_${pnum}`}>
                              <td className="sticky left-0 z-10 border-b border-r border-border bg-surface px-3 py-2 font-medium text-ink">
                                {teacherViewData.shiftsUsed.length > 1
                                  ? `${sh.name.split(' ')[0]} · ${sl.label}`
                                  : sl.label}
                              </td>
                              <td className="border-b border-r border-border px-3 py-2 text-muted tabular-nums">
                                {formatMinutes(sl.startMin)}–{formatMinutes(sl.endMin)}
                              </td>
                              {input.workingDays.map((d) => {
                                if (pnum > getShiftActivePeriods(sh, d, input.workingDays)) {
                                  return (
                                    <td
                                      key={d}
                                      className="border-b border-r border-border bg-surface-subtle px-2 py-2 text-center text-muted"
                                    >
                                      —
                                    </td>
                                  );
                                }
                                const cell = teacherViewData.cells.get(`${sh.id}__${pnum}__${d}`);
                                if (!cell) {
                                  return (
                                    <td
                                      key={d}
                                      className="border-b border-r border-border px-2 py-2 text-center text-muted"
                                    >
                                      Free
                                    </td>
                                  );
                                }
                                const st = getSubjectCellStyle(cell.color, isDark);
                                return (
                                  <td
                                    key={d}
                                    style={{
                                      backgroundColor: st.backgroundColor,
                                      borderLeftColor: st.borderLeftColor,
                                      borderLeftWidth: '3px',
                                    }}
                                    className="border-b border-r border-cell-border bg-cell px-2.5 py-2 text-center font-semibold text-ink hover:bg-cell-hover"
                                  >
                                    {cell.label}
                                    {cell.isDouble ? ' [2P]' : ''}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        }),
                    )}
                    <tr className="bg-surface-subtle font-semibold">
                      <td className="sticky left-0 z-10 border-b border-r border-border bg-surface-subtle px-3 py-2 text-ink">
                        Daily Total
                      </td>
                      <td className="border-b border-r border-border px-3 py-2 text-muted tabular-nums">
                        {teacherViewData.weeklyTotal} / wk
                      </td>
                      {input.workingDays.map((d) => (
                        <td
                          key={d}
                          className="border-b border-r border-border px-3 py-2 text-center text-ink tabular-nums"
                        >
                          {teacherViewData.dayTotals[d] || 0}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: WEEKLY TOTALS & ALL PLAIN-LANGUAGE ISSUES */}
          {activeTab === 'summary' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="min-w-0 rounded-lg border border-border bg-surface p-4 shadow-card sm:p-5 lg:col-span-7">
                <h3 className="text-sm font-semibold text-ink">
                  Actual Periods per Week (Counting Half-Day Saturday)
                </h3>
                <p className="mt-1 text-xs text-muted">
                  Exact weekly total delivered for each class &amp; subject after half-day Saturday
                  truncation.
                </p>
                <div className="mt-3 max-h-[460px] overflow-x-auto overflow-y-auto">
                  <table className="w-full min-w-[440px] border-collapse text-xs">
                    <thead>
                      <tr className="bg-surface-subtle text-left">
                        <th className="border-b border-border px-2.5 py-2 font-semibold text-ink">
                          Class / Stream
                        </th>
                        <th className="border-b border-border px-2.5 py-2 font-semibold text-ink">
                          Subject
                        </th>
                        <th className="border-b border-border px-2.5 py-2 font-semibold text-ink">
                          Periods
                        </th>
                        <th className="border-b border-border px-2.5 py-2 font-semibold text-ink">
                          Days
                        </th>
                        <th className="border-b border-border px-2.5 py-2 text-right font-semibold text-ink">
                          Actual / Wk
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {subjectSummaries.map((sm) => (
                        <tr key={sm.demandId} className="border-b border-border">
                          <td className="px-2.5 py-1.5 font-medium text-ink">
                            {sm.sectionIds.map((sid) => secById[sid]?.name || sid).join(', ')}
                          </td>
                          <td className="px-2.5 py-1.5 text-ink">
                            {sm.subjectIds.map((s) => subjById[s]?.name || s).join(' / ')}
                            {sm.pinnedToSaturday && (
                              <span className="ml-1.5 rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">
                                Sat
                              </span>
                            )}
                          </td>
                          <td className="px-2.5 py-1.5 text-muted tabular-nums">
                            {sm.periodNumbers.map((p) => `P${p}`).join(', ') || 'Missing'}
                          </td>
                          <td className="px-2.5 py-1.5 text-muted">
                            {formatDayList(sm.scheduledDays)}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-semibold text-ink tabular-nums">
                            {sm.actualPeriodsPerWeek}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="min-w-0 space-y-4 lg:col-span-5">
                <div className="rounded-lg border border-border bg-surface p-4 shadow-card sm:p-5">
                  <h3 className="text-sm font-semibold text-danger">
                    Must Fix ({diagnostics.mustFixCount})
                  </h3>
                  {diagnostics.mustFixCount === 0 ? (
                    <p className="mt-2 text-xs text-accent">
                      Everything required is clean — no clashes or missing limits.
                    </p>
                  ) : (
                    <div className="mt-2 max-h-60 space-y-3 overflow-y-auto">
                      {diagnostics.mustFix.map((grp) => (
                        <div key={grp.category} className="space-y-1.5">
                          <div className="text-[11px] font-semibold text-muted">{grp.category}</div>
                          {grp.items.map((item) => (
                            <div
                              key={item.id}
                              className="flex flex-col gap-2 rounded-lg border border-danger-border bg-danger-soft p-2.5 text-xs text-ink sm:flex-row sm:items-center sm:justify-between"
                            >
                              <span>{item.message}</span>
                              {item.action && (
                                <button
                                  type="button"
                                  onClick={() => onNavigateToFix(item.action!)}
                                  className="btn-primary w-full shrink-0 px-2.5 py-1 text-[11px] sm:w-auto"
                                >
                                  {item.action.label}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-border bg-surface p-4 shadow-card sm:p-5">
                  <h3 className="text-sm font-semibold text-warning">
                    Warnings ({diagnostics.warningCount})
                  </h3>
                  {diagnostics.warningCount === 0 ? (
                    <p className="mt-2 text-xs text-accent">
                      No warnings — consecutive limits, grade totals, and free periods are all clean.
                    </p>
                  ) : (
                    <div className="mt-2 max-h-64 space-y-3 overflow-y-auto">
                      {diagnostics.warnings.map((grp) => (
                        <div key={grp.category} className="space-y-1.5">
                          <div className="text-[11px] font-semibold text-muted">{grp.category}</div>
                          {grp.items.map((item) => (
                            <div
                              key={item.id}
                              className="flex flex-col gap-2 rounded-lg border border-warning-border bg-warning-soft p-2.5 text-xs text-ink sm:flex-row sm:items-center sm:justify-between"
                            >
                              <span>{item.message}</span>
                              {item.action && (
                                <button
                                  type="button"
                                  onClick={() => onNavigateToFix(item.action!)}
                                  className="btn-secondary w-full shrink-0 px-2.5 py-1 text-[11px] sm:w-auto"
                                >
                                  {item.action.label}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
