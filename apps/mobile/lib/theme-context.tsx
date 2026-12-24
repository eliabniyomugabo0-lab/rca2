import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import {
  darkTheme,
  rcaColors,
  rcaDarkColors,
  theme,
  type RcaColors,
  type ThemeMode,
} from './theme';
import type { MD3Theme } from 'react-native-paper';

/**
 * Appearance context for the mobile app.
 *
 * Modes: `light`, `dark` ("Jarvis darkness" — see `rcaDarkColors` in
 * theme.ts), and `system` (follows the device setting via useColorScheme).
 * The choice persists on-device in AsyncStorage under `rca-theme-mode`;
 * a fresh install defaults to light.
 * screens read `colors`/`paperTheme` from here instead of importing the
 * static light palette, and build their StyleSheets from `colors` via a
 * `createStyles(colors)` factory so they repaint on a theme switch.
 */

export interface RcaThemeContextValue {
  mode: ThemeMode;
  resolvedTheme: 'light' | 'dark';
  setMode: (mode: ThemeMode) => void;
  colors: RcaColors;
  paperTheme: MD3Theme;
}

const STORAGE_KEY = 'rca-theme-mode';

const RcaThemeContext = createContext<RcaThemeContextValue | undefined>(undefined);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const systemScheme = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>('light');

  useEffect(() => {
    let mounted = true;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((value) => {
        if (!mounted) return;
        if (value === 'light' || value === 'dark' || value === 'system') {
          setModeState(value);
        }
      })
      .catch(() => {
        /* storage unavailable — keep the light default. */
      });
    return () => {
      mounted = false;
    };
  }, []);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    AsyncStorage.setItem(STORAGE_KEY, next).catch(() => {
      /* ignore — the choice still applies for this session. */
    });
  }, []);

  const value = useMemo<RcaThemeContextValue>(() => {
    const resolvedTheme: 'light' | 'dark' =
      mode === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : mode;
    const isDark = resolvedTheme === 'dark';
    return {
      mode,
      resolvedTheme,
      setMode,
      colors: isDark ? rcaDarkColors : rcaColors,
      paperTheme: isDark ? darkTheme : theme,
    };
  }, [mode, systemScheme, setMode]);

  return <RcaThemeContext.Provider value={value}>{children}</RcaThemeContext.Provider>;
}

export function useRcaTheme(): RcaThemeContextValue {
  const context = useContext(RcaThemeContext);
  if (!context) throw new Error('useRcaTheme must be used within <ThemeProvider>');
  return context;
}
