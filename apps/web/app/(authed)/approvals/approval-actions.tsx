'use client';

import { CheckCircle2, PenLine, XCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { actOnStepAction, signDocumentAction } from '../documents/actions';
import { approveTransactionAction } from '../inventory/actions';

export type ApprovalActionTarget =
  | { kind: 'document-step'; stepId: string; stepKind: string }
  | { kind: 'transaction'; transactionId: string };

/**
 * Inline approve / reject / sign controls for the Approvals inbox.
 * Every decision goes through the same server actions (and therefore the
 * same permission, authority and RLS checks) as the document and inventory
 * detail pages — this component only collects the decision, with the same
 * confirmation step those pages use.
 */
export function ApprovalActions({
  target,
  panel = false,
}: {
  target: ApprovalActionTarget;
  /** Panel mode renders the large solid buttons used in the details card. */
  panel?: boolean;
}) {
  const router = useRouter();
  const [deciding, setDeciding] = useState<'approve' | 'reject' | 'sign' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSignStep = target.kind === 'document-step' && target.stepKind === 'sign';

  const applyDecision = async () => {
    if (!deciding) return;
    setBusy(true);
    setError(null);

    const result =
      deciding === 'sign' && target.kind === 'document-step'
        ? await signDocumentAction(target.stepId)
        : target.kind === 'document-step'
          ? await actOnStepAction(target.stepId, { decision: deciding, notes: '' })
          : await approveTransactionAction(target.transactionId, { decision: deciding });

    setBusy(false);

    if (!result.ok) {
      setError(result.error?.message ?? 'Could not save the decision.');
      setDeciding(null);
      return;
    }

    setDeciding(null);
    router.refresh();
  };

  const approveClass = panel
    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
    : 'border-emerald-600/40 text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-500/10';
  const rejectClass = panel
    ? undefined
    : 'border-destructive/40 text-destructive hover:bg-destructive/10';
  const buttonSize = panel ? 'default' : 'sm';

  return (
    <span className="inline-flex flex-col items-start gap-1.5">
      <span className="inline-flex flex-wrap gap-2">
        {isSignStep ? (
          <Button
            size={buttonSize}
            variant={panel ? 'default' : 'outline'}
            className={panel ? undefined : approveClass}
            onClick={() => setDeciding('sign')}
          >
            <PenLine className="h-4 w-4" aria-hidden />
            Sign
          </Button>
        ) : (
          <>
            <Button
              size={buttonSize}
              variant={panel ? 'default' : 'outline'}
              className={approveClass}
              onClick={() => setDeciding('approve')}
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden />
              {panel ? 'Approve Request' : 'Approve'}
            </Button>
            <Button
              size={buttonSize}
              variant={panel ? 'destructive' : 'outline'}
              className={rejectClass}
              onClick={() => setDeciding('reject')}
            >
              <XCircle className="h-4 w-4" aria-hidden />
              {panel ? 'Reject Request' : 'Reject'}
            </Button>
          </>
        )}
      </span>
      {error && (
        <span role="alert" className="max-w-xs text-xs text-destructive">
          {error}
        </span>
      )}

      <ConfirmDialog
        open={deciding !== null}
        onClose={() => setDeciding(null)}
        onConfirm={applyDecision}
        title={
          deciding === 'sign'
            ? 'Sign this document?'
            : deciding === 'reject'
              ? 'Reject this request?'
              : 'Approve this request?'
        }
        message={
          deciding === 'sign'
            ? 'Your verified signature will be applied to the current version and recorded in the audit trail.'
            : deciding === 'reject'
              ? 'The request will be marked rejected and the requester notified. This decision is recorded in the audit trail.'
              : 'The request will move to the next workflow step (or complete) and the requester notified.'
        }
        confirmLabel={deciding === 'sign' ? 'Sign' : deciding === 'reject' ? 'Reject' : 'Approve'}
        destructive={deciding === 'reject'}
        loading={busy}
      />
    </span>
  );
}
