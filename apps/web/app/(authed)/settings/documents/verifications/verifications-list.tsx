'use client';

import { Eye } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatRelativeTime } from '@rca/shared';
import type { StaffSignatureProfile } from '@rca/types';
import {
  getSignatureProfileUrlAction,
  revokeSignatureProfileAction,
  verifySignatureProfileAction,
} from '../../../documents/actions';

export type VerificationRow = StaffSignatureProfile & {
  person_name: string;
  department_name: string | null;
};

export function VerificationsList({
  pending,
  verified,
  canRevoke,
}: {
  pending: VerificationRow[];
  verified: VerificationRow[];
  canRevoke: boolean;
}) {
  const router = useRouter();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [revokeReasons, setRevokeReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (id: string, fn: () => Promise<{ ok: boolean; error?: { message: string } }>) => {
    setBusyId(id);
    setError(null);
    const result = await fn();
    setBusyId(null);
    if (!result.ok) {
      setError(result.error?.message ?? 'Something went wrong.');
      return;
    }
    router.refresh();
  };

  const preview = async (profileId: string) => {
    setError(null);
    const result = await getSignatureProfileUrlAction(profileId);
    if (!result.ok || !result.data?.url) {
      setError(result.error?.message ?? 'Could not open the signature image.');
      return;
    }
    window.open(result.data.url, '_blank', 'noopener,noreferrer');
  };

  const renderRow = (row: VerificationRow, mode: 'pending' | 'verified') => (
    <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="font-medium">
          {row.display_name}
          <span className="text-muted-foreground"> · {row.person_name}</span>
        </p>
        <p className="text-sm text-muted-foreground">
          {row.official_position}
          {row.department_name ? ` · ${row.department_name}` : ''} · Registered{' '}
          {formatRelativeTime(row.registered_at)}
          {row.verified_at ? ` · Verified ${formatRelativeTime(row.verified_at)}` : ''}
        </p>
        {row.verification_notes && (
          <p className="text-xs text-muted-foreground">Notes: {row.verification_notes}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => void preview(row.id)}>
          <Eye className="h-4 w-4" aria-hidden /> Preview
        </Button>
        {mode === 'pending' && (
          <>
            <Input
              aria-label={`Verification notes for ${row.display_name}`}
              placeholder="Notes (optional)"
              className="h-8 w-48"
              value={notes[row.id] ?? ''}
              onChange={(e) => setNotes((prev) => ({ ...prev, [row.id]: e.target.value }))}
            />
            <Button
              type="button"
              size="sm"
              disabled={busyId === row.id}
              onClick={() =>
                void act(row.id, () =>
                  verifySignatureProfileAction(row.id, {
                    status: 'verified',
                    notes: notes[row.id] ?? '',
                  }),
                )
              }
            >
              Verify &amp; activate
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busyId === row.id}
              onClick={() =>
                void act(row.id, () =>
                  verifySignatureProfileAction(row.id, {
                    status: 'rejected',
                    notes: notes[row.id] ?? '',
                  }),
                )
              }
            >
              Reject
            </Button>
          </>
        )}
        {mode === 'verified' && canRevoke && (
          <>
            <Input
              aria-label={`Revocation reason for ${row.display_name}`}
              placeholder="Revocation reason"
              className="h-8 w-48"
              value={revokeReasons[row.id] ?? ''}
              onChange={(e) => setRevokeReasons((prev) => ({ ...prev, [row.id]: e.target.value }))}
            />
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={busyId === row.id || (revokeReasons[row.id] ?? '').trim().length < 2}
              onClick={() =>
                void act(row.id, () =>
                  revokeSignatureProfileAction(row.id, { reason: revokeReasons[row.id] ?? '' }),
                )
              }
            >
              Revoke
            </Button>
          </>
        )}
      </div>
    </li>
  );

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="rounded-md border border-destructive-border bg-destructive-bg px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <section>
        <h3 className="mb-1 flex items-center gap-2 text-base font-semibold">
          Awaiting verification
          {pending.length > 0 && <Badge variant="warning">{pending.length}</Badge>}
        </h3>
        {pending.length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">No signature profiles are awaiting verification.</p>
        ) : (
          <ul className="divide-y divide-border">{pending.map((row) => renderRow(row, 'pending'))}</ul>
        )}
      </section>

      <section>
        <h3 className="mb-1 text-base font-semibold">Verified &amp; active</h3>
        {verified.length === 0 ? (
          <p className="py-3 text-sm text-muted-foreground">No active signature profiles yet.</p>
        ) : (
          <ul className="divide-y divide-border">{verified.map((row) => renderRow(row, 'verified'))}</ul>
        )}
      </section>
    </div>
  );
}
