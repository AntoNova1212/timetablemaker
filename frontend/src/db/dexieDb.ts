import Dexie, { type Table } from 'dexie';
import type {
  CurriculumRequirement,
  DayOfWeek,
  MasterPlacement,
  Shift,
  SolveResponse,
  TimetableInput,
} from '../types/timetable';

export interface LocalProject {
  id: string;
  name: string;
  logoDataUrl?: string | null;
  input: TimetableInput;
  placements: MasterPlacement[];
  lastSolveResponse?: SolveResponse | null;
  syncStatus: 'local_only' | 'synced' | 'dirty';
  cloudId?: string | null;
  updatedAt: number;
  createdAt: number;
}

export interface HistorySnapshot {
  id?: number;
  projectId: string;
  placements: MasterPlacement[];
  createdAt: number;
}

class SlotifyDB extends Dexie {
  projects!: Table<LocalProject, string>;
  history!: Table<HistorySnapshot, number>;

  constructor() {
    super('SlotifyDB');
    this.version(1).stores({
      projects: 'id, updatedAt, syncStatus, cloudId',
      history: '++id, projectId, createdAt',
    });
  }
}

export const db = new SlotifyDB();

/**
 * Normalizes a legacy weekly draft (ShalaGrid v1) into the Daily-Master format
 * so existing local or cloud drafts are never lost after upgrading to Slotify.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function normalizeToDailyMasterProject(raw: any): LocalProject {
  const input = raw.input ?? {};
  const workingDays: DayOfWeek[] =
    Array.isArray(input.workingDays) && input.workingDays.length > 0
      ? input.workingDays
      : ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const shifts: Shift[] = (input.shifts ?? []).map((sh: any) => {
    const periodSlots = (sh.slots ?? []).filter(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (s: any) => s.kind === 'PERIOD',
    );
    const weekdayPeriods = sh.weekdayPeriods ?? Math.max(1, periodSlots.length || 8);
    let saturdayPeriods = sh.saturdayPeriods;
    if (saturdayPeriods === undefined) {
      saturdayPeriods = workingDays.includes('SAT') ? Math.min(4, weekdayPeriods) : 0;
    }
    return {
      ...sh,
      weekdayPeriods,
      saturdayPeriods,
    };
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const requirements: CurriculumRequirement[] = (input.requirements ?? []).map((r: any) => {
    const blockSize = Math.max(1, Number(r.blockSize || 1));
    if (r.periodsPerDay !== undefined) {
      return {
        ...r,
        blockSize,
        periodsPerDay: Math.max(blockSize, Number(r.periodsPerDay)),
      };
    }
    // Migrate legacy periodsPerWeek -> Daily-Master periodsPerDay + daysPerWeek
    const ppw = Math.max(1, Number(r.periodsPerWeek || workingDays.length));
    if (ppw >= workingDays.length * blockSize) {
      return {
        ...r,
        blockSize,
        periodsPerDay: blockSize,
        daysPerWeek: null,
        fixedDays: null,
      };
    }
    const days = Math.max(1, Math.min(workingDays.length, Math.round(ppw / blockSize)));
    return {
      ...r,
      blockSize,
      periodsPerDay: blockSize,
      daysPerWeek: days < workingDays.length ? days : null,
      fixedDays: null,
    };
  });

  const normalizedInput: TimetableInput = {
    schoolName: input.schoolName || 'Untitled School',
    academicYear: input.academicYear || '2026-27',
    boardPreset: input.boardPreset || 'CBSE',
    gradesOffered: input.gradesOffered ?? null,
    workingDays,
    shifts,
    resources: input.resources ?? [],
    sections: input.sections ?? [],
    subjects: input.subjects ?? [],
    teachers: input.teachers ?? [],
    requirements,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    electiveGroups: (input.electiveGroups ?? []).map((g: any) => ({
      ...g,
      blockSize: g.blockSize ?? 1,
      periodsPerDay: g.periodsPerDay ?? 1,
      daysPerWeek: g.daysPerWeek ?? null,
      fixedDays: g.fixedDays ?? null,
      pinToSaturday: Boolean(g.pinToSaturday),
    })),
    lockedPlacements: Array.isArray(input.lockedPlacements) ? input.lockedPlacements : [],
  };

  const placements: MasterPlacement[] = Array.isArray(raw.placements) ? raw.placements : [];

  return {
    id: raw.id || `proj_${Date.now()}`,
    name: raw.name || normalizedInput.schoolName,
    logoDataUrl: raw.logoDataUrl ?? null,
    input: normalizedInput,
    placements,
    lastSolveResponse: raw.lastSolveResponse ?? null,
    syncStatus: raw.syncStatus || 'local_only',
    cloudId: raw.cloudId ?? null,
    createdAt: raw.createdAt || Date.now(),
    updatedAt: raw.updatedAt || Date.now(),
  };
}

let _legacyMigrationDone = false;

/**
 * One-time compatibility migration: copies any existing drafts from the legacy
 * `ShalaGridDB` IndexedDB database into `SlotifyDB` without deleting the backup.
 */
export async function migrateLegacyDraftsIfNeeded(): Promise<void> {
  if (_legacyMigrationDone || typeof indexedDB === 'undefined') return;
  _legacyMigrationDone = true;
  try {
    if (typeof indexedDB.databases === 'function') {
      const dbs = await indexedDB.databases();
      if (!dbs.some((d) => d.name === 'ShalaGridDB')) return;
    }
    const legacy = new Dexie('ShalaGridDB');
    legacy.version(1).stores({
      projects: 'id, updatedAt, syncStatus, cloudId',
      history: '++id, projectId, createdAt',
    });
    await legacy.open();
    const legacyProjects = await legacy.table('projects').toArray();
    for (const lp of legacyProjects) {
      const exists = await db.projects.get(lp.id);
      if (!exists) {
        await db.projects.put(normalizeToDailyMasterProject(lp));
      }
    }
    legacy.close();
  } catch {
    // Legacy database absent or inaccessible; safe to continue.
  }
}

export async function saveProjectLocally(project: LocalProject): Promise<void> {
  await db.projects.put({
    ...project,
    updatedAt: Date.now(),
  });
}

export async function listLocalProjects(): Promise<LocalProject[]> {
  await migrateLegacyDraftsIfNeeded();
  const rows = await db.projects.orderBy('updatedAt').reverse().toArray();
  return rows.map(normalizeToDailyMasterProject);
}

export async function getLocalProject(id: string): Promise<LocalProject | undefined> {
  await migrateLegacyDraftsIfNeeded();
  const row = await db.projects.get(id);
  return row ? normalizeToDailyMasterProject(row) : undefined;
}

export async function deleteLocalProject(id: string): Promise<void> {
  await db.transaction('rw', db.projects, db.history, async () => {
    await db.projects.delete(id);
    await db.history.where('projectId').equals(id).delete();
  });
}
