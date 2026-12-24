'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';

/**
 * Theme switching for the web dashboard.
 *
 * Modes: `light`, `dark` ("Jarvis darkness" — see the `.dark` tokens in
 * `@rca/design-tokens/css`), and `system` (follows the OS/browser
 * `prefers-color-scheme`). The choice persists in localStorage under
 * `rca-theme`; an inline script in the root layout applies it before the
 * first paint so there is no flash of the wrong theme (see the Next.js
 * "preventing flash before hydration" guide).
 */

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'rca-theme';
const MODES: ThemeMode[] = ['light', 'dark', 'system'];

interface ThemeContextValue {
  mode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
  cycleMode: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function systemTheme(): ResolvedTheme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function storedMode(): ThemeMode {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    if (value === 'light' || value === 'dark' || value === 'system') return value;
  } catch {
    /* localStorage unavailable — fall through to the default. */
  }
  return 'light';
}

function applyMode(mode: ThemeMode): ResolvedTheme {
  const resolved = mode === 'system' ? systemTheme() : mode;
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  return resolved;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  // Keep the server and first client render identical. The inline script in
  // the root layout has already applied the stored theme before first paint.
  const [mode, setModeState] = useState<ThemeMode>('light');
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>('light');
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const initialMode = storedMode();
    setModeState(initialMode);
    setResolvedTheme(applyMode(initialMode));
    setHydrated(true);
  }, []);

  // Re-apply after hydration when the saved preference is known.
  useLayoutEffect(() => {
    if (!hydrated) return;
    setResolvedTheme(applyMode(mode));
  }, [mode, hydrated]);

  // In System mode, follow OS changes live.
  useEffect(() => {
    if (mode !== 'system') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setResolvedTheme(applyMode('system'));
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, [mode]);

  const setMode = useCallback((next: ThemeMode) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* ignore — theme still applies for this session. */
    }
    setModeState(next);
  }, []);

  const cycleMode = useCallback(() => {
    setModeState((current) => {
      const next = MODES[(MODES.indexOf(current) + 1) % MODES.length] ?? 'system';
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  return (
    <ThemeContext.Provider value={{ mode, resolvedTheme, setMode, cycleMode }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within <ThemeProvider>');
  return context;
}
