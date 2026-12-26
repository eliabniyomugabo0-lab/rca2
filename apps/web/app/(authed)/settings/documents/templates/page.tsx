import { PageHeader } from '@/components/shared/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { hasPermission, requireUser } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import type { DocumentCategoryRecord, DocumentTemplate } from '@rca/types';
import { TemplatesManager } from './templates-manager';

export const metadata = { title: 'Document templates' };

export default async function TemplatesPage() {
  const user = await requireUser();

  if (!hasPermission(user.profile, 'documents.configure')) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Document templates"
          breadcrumb={[{ label: 'Settings', href: '/settings' }]}
        />
        <EmptyState
          title="Administrators only"
          description="Managing document templates requires the documents.configure permission."
        />
      </div>
    );
  }

  const supabase = await createClient();
  const [{ data: templates }, { data: categories }, { data: departments }] = await Promise.all([
    supabase.from('document_templates').select('*').order('created_at', { ascending: false }),
    supabase.from('document_categories').select('*').eq('is_active', true).order('display_name'),
    supabase.from('departments').select('id, name').order('name'),
  ]);

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        title="Document templates"
        description="Reusable starting points for common RCA documents. Creating from a template copies its starter file (if any) as version 1."
        breadcrumb={[{ label: 'Settings', href: '/settings' }]}
      />
      <Card>
        <CardHeader>
          <CardTitle>Templates</CardTitle>
          <CardDescription>Templates are starting points only — every created document still follows its category workflow.</CardDescription>
        </CardHeader>
        <CardContent>
          <TemplatesManager
            userId={user.id}
            templates={(templates ?? []) as DocumentTemplate[]}
            categories={(categories ?? []) as DocumentCategoryRecord[]}
            departments={departments ?? []}
          />
        </CardContent>
      </Card>
    </div>
  );
}
