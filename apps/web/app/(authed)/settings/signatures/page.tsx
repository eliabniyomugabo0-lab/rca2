import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/shared/page-header';
import { requireUser } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { formatRelativeTime } from '@rca/shared';
import type { StaffSignatureProfile } from '@rca/types';
import { SignatureEnrolForm } from './signature-form';

export const metadata = { title: 'My signature' };

export default async function SignatureSettingsPage() {
  const user = await requireUser();
  const supabase = await createClient();

  const [{ data: existingProfiles }, { data: departments }, { data: profile }] = await Promise.all([
    supabase
      .from('staff_signature_profiles')
      .select('*')
      .eq('profile_id', user.id)
      .order('registered_at', { ascending: false }),
    supabase.from('departments').select('id, name').eq('is_active', true).order('name'),
    supabase.from('profiles').select('first_name, last_name, position, department_id').eq('id', user.id).single(),
  ]);

  const signatureProfiles = (existingProfiles ?? []) as StaffSignatureProfile[];
  const activeProfile = signatureProfiles.find((item) => item.is_active) ?? null;
  const pendingProfile =
    signatureProfiles.find((item) => item.verification_status === 'pending') ?? null;
  const sig = pendingProfile ?? activeProfile ?? signatureProfiles[0] ?? null;
  const deptName = (id: string | null) =>
    id ? (departments ?? []).find((d) => d.id === id)?.name ?? null : null;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="My signature"
        description="Your verified signature profile, used only when you sign documents yourself."
        breadcrumb={[{ label: 'Settings', href: '/settings' }]}
      />

      {[pendingProfile, activeProfile]
        .filter((item, index, all): item is StaffSignatureProfile =>
          Boolean(item) && all.findIndex((other) => other?.id === item?.id) === index,
        )
        .map((item) => (
          <Card key={item.id}>
            <CardHeader>
              <CardTitle>
                {item.is_active ? 'Active signature profile' : 'Pending signature profile'}
              </CardTitle>
              <CardDescription>
                {item.display_name} · {item.official_position}
                {deptName(item.department_id) ? ` · ${deptName(item.department_id)}` : ''}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2 text-sm">
              {item.is_active && <Badge variant="success">Verified &amp; active</Badge>}
              {item.verification_status === 'pending' && <Badge variant="warning">Pending verification</Badge>}
              {item.verification_status === 'rejected' && <Badge variant="danger">Rejected</Badge>}
              <span className="text-muted-foreground">
                Registered {formatRelativeTime(item.registered_at)}
                {item.verified_at ? ` · Verified ${formatRelativeTime(item.verified_at)}` : ''}
              </span>
              {item.verification_notes && (
                <p className="w-full text-muted-foreground">Verifier notes: {item.verification_notes}</p>
              )}
              {item.revocation_reason && (
                <p className="w-full text-muted-foreground">Revocation reason: {item.revocation_reason}</p>
              )}
            </CardContent>
          </Card>
        ))}

      <Card>
        <CardHeader>
          <CardTitle>{sig ? 'Enroll a new signature version' : 'Register your signature'}</CardTitle>
          <CardDescription>
            Upload a PNG of your signature. An administrator must verify a new version before
            it becomes active; your current active signature remains available until then.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SignatureEnrolForm
            userId={user.id}
            defaultDisplayName={`${profile?.first_name ?? ''} ${profile?.last_name ?? ''}`.trim()}
            defaultPosition={profile?.position ?? ''}
            departments={departments ?? []}
          />
        </CardContent>
      </Card>
    </div>
  );
}
