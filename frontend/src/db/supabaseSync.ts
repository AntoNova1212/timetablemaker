import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { db, normalizeToDailyMasterProject, type LocalProject } from './dexieDb';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

let _client: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured || !SUPABASE_URL || !SUPABASE_ANON_KEY) return null;
  if (!_client) {
    _client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  }
  return _client;
}

export interface CloudTimetableRow {
  id: string;
  user_id: string;
  local_id: string | null;
  name: string;
  school_name: string;
  academic_year: string;
  board_preset: 'CBSE' | 'ICSE' | 'STATE';
  schema_version: number;
  data: {
    logoDataUrl?: string | null;
    input: LocalProject['input'];
    placements?: LocalProject['placements'];
    lastSolveResponse?: LocalProject['lastSolveResponse'];
  };
  updated_at: string;
}

export async function getCurrentUser(): Promise<User | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data } = await client.auth.getUser();
  return data.user ?? null;
}

export async function signInWithEmailPassword(email: string, password: string) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase is not configured in environment variables.');
  return client.auth.signInWithPassword({ email, password });
}

export async function signUpWithEmailPassword(email: string, password: string) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase is not configured in environment variables.');
  return client.auth.signUp({ email, password });
}

export async function signInWithMagicLink(email: string) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase is not configured in environment variables.');
  return client.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: window.location.origin },
  });
}

export async function signInWithGoogle() {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase is not configured in environment variables.');
  return client.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin },
  });
}

export async function signOutCloud() {
  const client = getSupabaseClient();
  if (!client) return;
  await client.auth.signOut();
}

export async function migrateAndSyncProject(
  project: LocalProject,
  user: User,
): Promise<LocalProject> {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase is not configured.');

  const payload = {
    user_id: user.id,
    local_id: project.id,
    name: project.name || project.input.schoolName || 'Untitled Timetable',
    school_name: project.input.schoolName,
    academic_year: project.input.academicYear,
    board_preset: project.input.boardPreset,
    schema_version: 2,
    data: {
      logoDataUrl: project.logoDataUrl ?? null,
      input: project.input,
      placements: project.placements,
      lastSolveResponse: project.lastSolveResponse ?? null,
    },
  };

  const { data, error } = await client
    .from('timetables')
    .upsert(payload, { onConflict: 'user_id,local_id' })
    .select('id, updated_at')
    .single();

  if (error) throw new Error(error.message);

  const synced: LocalProject = {
    ...project,
    cloudId: data.id,
    syncStatus: 'synced',
    updatedAt: Date.now(),
  };
  await db.projects.put(synced);
  return synced;
}

export async function fetchCloudProjects(): Promise<CloudTimetableRow[]> {
  const client = getSupabaseClient();
  if (!client) return [];
  const { data, error } = await client
    .from('timetables')
    .select('*')
    .order('updated_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as CloudTimetableRow[];
}

export async function importCloudProjectToLocal(row: CloudTimetableRow): Promise<LocalProject> {
  const local = normalizeToDailyMasterProject({
    id: row.local_id || `cloud_${row.id}`,
    cloudId: row.id,
    name: row.name,
    logoDataUrl: row.data.logoDataUrl ?? null,
    input: row.data.input,
    placements: row.data.placements ?? [],
    lastSolveResponse: row.data.lastSolveResponse ?? null,
    syncStatus: 'synced',
    createdAt: Date.parse(row.updated_at) || Date.now(),
    updatedAt: Date.parse(row.updated_at) || Date.now(),
  });
  await db.projects.put(local);
  return local;
}
