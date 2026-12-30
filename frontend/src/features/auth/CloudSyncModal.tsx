import React, { useEffect, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { CheckCircle2, Cloud, CloudUpload, Info, LogOut, X } from 'lucide-react';
import type { LocalProject } from '../../db/dexieDb';
import {
  fetchCloudProjects,
  importCloudProjectToLocal,
  isSupabaseConfigured,
  migrateAndSyncProject,
  signInWithEmailPassword,
  signInWithGoogle,
  signInWithMagicLink,
  signOutCloud,
  signUpWithEmailPassword,
  type CloudTimetableRow,
} from '../../db/supabaseSync';

interface Props {
  open: boolean;
  user: User | null;
  activeProject: LocalProject | null;
  onClose: () => void;
  onUserChanged: (user: User | null) => void;
  onProjectUpdated: (project: LocalProject) => void;
}

export const CloudSyncModal: React.FC<Props> = ({
  open,
  user,
  activeProject,
  onClose,
  onUserChanged,
  onProjectUpdated,
}) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authMode, setAuthMode] = useState<'signin' | 'signup' | 'magic'>('signin');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [cloudRows, setCloudRows] = useState<CloudTimetableRow[]>([]);

  useEffect(() => {
    if (open && user && isSupabaseConfigured) {
      fetchCloudProjects()
        .then(setCloudRows)
        .catch(() => setCloudRows([]));
    }
  }, [open, user]);

  if (!open) return null;

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      if (authMode === 'magic') {
        const { error } = await signInWithMagicLink(email);
        if (error) throw error;
        setMsg('Check your inbox for the sign-in link.');
      } else if (authMode === 'signup') {
        const { data, error } = await signUpWithEmailPassword(email, password);
        if (error) throw error;
        if (data.user) {
          onUserChanged(data.user);
          if (activeProject) {
            const synced = await migrateAndSyncProject(activeProject, data.user);
            onProjectUpdated(synced);
          }
          setMsg('Account created and your local draft has been migrated to the cloud.');
        } else {
          setMsg('Check your email to confirm your account.');
        }
      } else {
        const { data, error } = await signInWithEmailPassword(email, password);
        if (error) throw error;
        if (data.user) {
          onUserChanged(data.user);
          if (activeProject) {
            const synced = await migrateAndSyncProject(activeProject, data.user);
            onProjectUpdated(synced);
          }
          const rows = await fetchCloudProjects();
          setCloudRows(rows);
          setMsg('Signed in and synced your local draft to Supabase.');
        }
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleManualSync = async () => {
    if (!user || !activeProject) return;
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const synced = await migrateAndSyncProject(activeProject, user);
      onProjectUpdated(synced);
      const rows = await fetchCloudProjects();
      setCloudRows(rows);
      setMsg('Draft synced to Supabase PostgreSQL.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Sync failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-lg border border-border bg-surface p-6 shadow-elevated">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Cloud className="h-5 w-5 text-primary" />
            <h3 className="text-base font-semibold text-ink">
              {user ? 'Cloud Save & Sync' : 'Sign in to Save Your Work'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-muted hover:bg-surface-subtle hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-2 text-xs leading-relaxed text-muted">
          Your draft is saved locally in your browser via IndexedDB. Sign in anytime to back up to
          Supabase PostgreSQL and access timetables across devices.
        </p>

        {!isSupabaseConfigured ? (
          <div className="mt-4 rounded-lg border border-border bg-surface-subtle p-4 text-xs text-ink">
            <div className="flex items-center gap-1.5 font-semibold text-primary">
              <Info className="h-4 w-4" /> Local-Only Mode Active
            </div>
            <p className="mt-1.5 leading-relaxed text-muted">
              Supabase credentials are not configured yet, so Slotify runs 100% locally in Dexie
              (IndexedDB). To enable Cloud Save, set{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-ink">VITE_SUPABASE_URL</code> and{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-ink">VITE_SUPABASE_ANON_KEY</code>{' '}
              in <code className="rounded bg-surface px-1 py-0.5 text-ink">frontend/.env</code> and run{' '}
              <code className="rounded bg-surface px-1 py-0.5 text-ink">
                supabase/migrations/001_init_timetables.sql
              </code>
              .
            </p>
          </div>
        ) : user ? (
          <div className="mt-4 space-y-4">
            <div className="flex items-center justify-between rounded-lg border border-border bg-accent-soft p-3 text-xs">
              <div>
                <div className="font-semibold text-accent">Signed in as</div>
                <div className="text-ink">{user.email}</div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  await signOutCloud();
                  onUserChanged(null);
                  setCloudRows([]);
                }}
                className="btn-secondary px-2.5 py-1.5"
              >
                <LogOut className="h-3.5 w-3.5" /> Sign Out
              </button>
            </div>

            {activeProject && (
              <button
                type="button"
                onClick={handleManualSync}
                disabled={busy}
                className="btn-primary w-full"
              >
                <CloudUpload className="h-4 w-4" />
                {busy ? 'Syncing…' : `Sync "${activeProject.input.schoolName}" to Cloud`}
              </button>
            )}

            {cloudRows.length > 0 && (
              <div>
                <div className="mb-2 text-xs font-semibold text-ink">
                  Saved Cloud Timetables ({cloudRows.length})
                </div>
                <div className="max-h-44 space-y-2 overflow-y-auto">
                  {cloudRows.map((row) => (
                    <div
                      key={row.id}
                      className="flex items-center justify-between rounded-lg border border-border p-2.5 text-xs"
                    >
                      <div>
                        <div className="font-semibold text-ink">
                          {row.school_name || row.name}
                        </div>
                        <div className="text-[11px] text-muted">
                          {row.board_preset} · {row.academic_year}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          const loaded = await importCloudProjectToLocal(row);
                          onProjectUpdated(loaded);
                          onClose();
                        }}
                        className="rounded-lg border border-border bg-surface-subtle px-2.5 py-1 text-xs font-medium text-ink hover:bg-border"
                      >
                        Open
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={handleAuth} className="mt-4 space-y-3">
            <div className="flex gap-1 rounded-lg border border-border bg-surface-subtle p-1 text-xs font-medium">
              {(['signin', 'signup', 'magic'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setAuthMode(m)}
                  className={`flex-1 rounded-md py-1.5 transition ${
                    authMode === m
                      ? 'bg-surface text-ink shadow-card'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {m === 'signin' ? 'Sign In' : m === 'signup' ? 'Create Account' : 'Magic Link'}
                </button>
              ))}
            </div>

            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@school.edu.in"
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-ink"
            />
            {authMode !== 'magic' && (
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password (min 6 characters)"
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs text-ink"
              />
            )}

            <button
              type="submit"
              disabled={busy}
              className="btn-primary w-full"
            >
              {busy
                ? 'Please wait…'
                : authMode === 'magic'
                  ? 'Send Magic Link'
                  : authMode === 'signup'
                    ? 'Create Account & Migrate Draft'
                    : 'Sign In & Migrate Draft'}
            </button>

            <button
              type="button"
              onClick={() => signInWithGoogle()}
              className="btn-secondary w-full"
            >
              Continue with Google
            </button>
          </form>
        )}

        {msg && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-border bg-accent-soft p-2.5 text-xs font-medium text-accent">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{msg}</span>
          </div>
        )}
        {err && (
          <div className="mt-3 rounded-lg border border-danger-border bg-danger-soft p-2.5 text-xs font-medium text-danger">
            {err}
          </div>
        )}
      </div>
    </div>
  );
};
