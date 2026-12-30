import type {
  BottleneckItem,
  CurriculumRequirement,
  FreeSlotInfo,
  MasterPlacement,
  SolveResponse,
  TimetableInput,
  ValidationIssue,
} from '../types/timetable';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';

export interface HealthInfo {
  status: string;
  model: string;
  ortoolsVersion: string;
  solverMaxWorkers: number;
  solverTimeoutSec: number;
  rateLimitPerMin: number;
  maxConcurrentSolves: number;
  cpuCount: number;
}

export async function checkBackendHealth(): Promise<HealthInfo> {
  const res = await fetch(`${API_BASE}/api/v1/health`);
  if (!res.ok) throw new Error(`Backend health check failed (${res.status})`);
  return res.json();
}

export async function fetchSample30x45(halfDaySaturday = true): Promise<TimetableInput> {
  const res = await fetch(
    `${API_BASE}/api/v1/sample/30x45?halfDaySaturday=${halfDaySaturday ? 'true' : 'false'}`,
  );
  if (!res.ok) throw new Error(`Failed to load 30x45 sample school (${res.status})`);
  return res.json();
}

export async function solveTimetableApi(
  input: TimetableInput,
  options?: { timeoutSec?: number; randomSeed?: number },
): Promise<SolveResponse> {
  const res = await fetch(`${API_BASE}/api/v1/solve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      input,
      options: options ?? {},
    }),
  });
  if (res.status === 429) {
    const retry = res.headers.get('Retry-After') || 'a few';
    throw new Error(`Solver rate limit reached. Please retry in ${retry} seconds.`);
  }
  if (!res.ok) {
    const text = await res.text();
    let msg = `Solver error (${res.status})`;
    try {
      const parsed = JSON.parse(text);
      if (parsed.detail) {
        msg =
          typeof parsed.detail === 'string'
            ? parsed.detail
            : parsed.detail.map((d: { msg?: string }) => d.msg).join('; ');
      }
    } catch {
      if (text) msg = text;
    }
    throw new Error(msg);
  }
  return res.json();
}

export async function validateScheduleApi(
  input: TimetableInput,
  placements: MasterPlacement[],
): Promise<{
  valid: boolean;
  hardViolations: ValidationIssue[];
  softWarnings: ValidationIssue[];
  precheckBottlenecks: BottleneckItem[];
  freeSlots: FreeSlotInfo[];
}> {
  const res = await fetch(`${API_BASE}/api/v1/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input, placements }),
  });
  if (!res.ok) throw new Error(`Validation request failed (${res.status})`);
  return res.json();
}

export async function autoAssignTeachersApi(input: TimetableInput): Promise<{
  requirements: CurriculumRequirement[];
  assignedCount: number;
  unassignedRequirementIds: string[];
  notes: string[];
}> {
  const res = await fetch(`${API_BASE}/api/v1/auto-assign-teachers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input }),
  });
  if (!res.ok) throw new Error(`Auto-assign failed (${res.status})`);
  return res.json();
}
