import type { Metadata, Viewport } from 'next';
import { ThemeProvider } from '@/components/theme-provider';
import { Providers } from '@/lib/query-provider';
import './globals.css';

/**
 * Applies the saved theme before first paint (no flash). Reads the same
 * `rca-theme` localStorage key as <ThemeProvider>. A saved `system` choice
 * follows the OS colour scheme; no saved choice defaults to light.
 */
const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("rca-theme");var d=t==="dark"||(t==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d);}catch(e){}})();`;

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'),
  title: {
    default: 'RCA Management — Rwanda Cricket Association',
    template: '%s · RCA Management',
  },
  description:
    'Internal management platform for the Rwanda Cricket Association: staff, departments, tasks, inventory, facilities and reports.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0f2140',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-background font-sans text-foreground antialiased">
        <Providers>
          <ThemeProvider>{children}</ThemeProvider>
        </Providers>
      </body>
    </html>
  );
}
