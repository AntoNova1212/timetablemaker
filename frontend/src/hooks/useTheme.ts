import { useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'slotify_theme';
const LEGACY_STORAGE_KEY = 'shalagrid_theme';

function getStoredPreference(): ThemePreference {
  try {
    const val = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    if (val === 'light' || val === 'dark' || val === 'system') {
      if (!localStorage.getItem(STORAGE_KEY)) {
        localStorage.setItem(STORAGE_KEY, val);
      }
      return val;
    }
  } catch {
    // ignore storage errors
  }
  return 'system';
}

function getSystemDark(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function useTheme() {
  const [preference, setPreferenceState] = useState<ThemePreference>(getStoredPreference);
  const [systemDark, setSystemDark] = useState<boolean>(getSystemDark);

  const isDark = preference === 'dark' || (preference === 'system' && systemDark);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [isDark]);

  const setPreference = (next: ThemePreference) => {
    setPreferenceState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
      localStorage.setItem(LEGACY_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  return { preference, isDark, setPreference };
}

/**
 * Generates clean, WCAG-AA compliant subject cell styles:
 * - Light mode: soft pastel tint blended over #FFFFFF + crisp 3px colored left edge.
 * - Dark mode: leaves cell background/border/hover to CSS tokens (#131B2A, #1F293D, hover #182235)
 *   while applying a vivid 3px colored left edge for the subject.
 */
export function getSubjectCellStyle(
  pastelHex: string,
  isDark: boolean,
): {
  backgroundColor?: string;
  borderLeftColor: string;
  borderColor?: string;
} {
  const clean = pastelHex.startsWith('#') && pastelHex.length === 7 ? pastelHex : '#dbeafe';
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);

  const minC = Math.min(r, g, b);
  const maxC = Math.max(r, g, b);
  const satBoost = (c: number) => {
    if (maxC === minC) return isDark ? 156 : 100;
    const norm = (c - minC) / (maxC - minC);
    return isDark ? Math.round(98 + norm * 140) : Math.round(45 + norm * 125);
  };
  const edgeR = satBoost(r);
  const edgeG = satBoost(g);
  const edgeB = satBoost(b);

  if (!isDark) {
    // Soft tint blended 42% over pure white (#FFFFFF) -> guaranteed > 11:1 contrast for #0F172A text
    const bgR = Math.round(255 - (255 - r) * 0.42);
    const bgG = Math.round(255 - (255 - g) * 0.42);
    const bgB = Math.round(255 - (255 - b) * 0.42);
    return {
      backgroundColor: `rgb(${bgR}, ${bgG}, ${bgB})`,
      borderLeftColor: `rgb(${edgeR}, ${edgeG}, ${edgeB})`,
      borderColor: '#E2E5EB',
    };
  }

  // Dark mode uses .tt-cell tokens (#131B2A bg, #1F293D border, #182235 hover) + vivid 3px subject edge
  return {
    borderLeftColor: `rgb(${edgeR}, ${edgeG}, ${edgeB})`,
  };
}
