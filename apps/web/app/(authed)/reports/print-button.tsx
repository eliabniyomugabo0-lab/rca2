'use client';

import type { ReactNode } from 'react';

/** Print tile for the Reports hub — the page is already print-friendly. */
export function PrintReportButton({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <button type="button" onClick={() => window.print()} className={className}>
      {children}
    </button>
  );
}
