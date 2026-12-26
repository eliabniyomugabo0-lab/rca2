import { PageHeader } from '@/components/shared/page-header';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/feedback';
import { hasPermission, requireUser } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import type { DocumentCategoryRecord } from '@rca/types';
import { NewDocumentForm } from './new-document-form';

export const metadata = { title: 'New document' };

export default async function NewDocumentPage() {
  const user = await requireUser();

  const canCreate =
    hasPermission(user.profile, 'documents.create') ||
    hasPermission(user.profile, 'documents.configure');

  if (!canCreate) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="New document"
          breadcrumb={[{ label: 'Documents', href: '/documents' }]}
        />
        <EmptyState
          title="You cannot create documents"
          description="Creating documents in a category requires administrator-granted authority for that category. Ask an administrator if you believe this is incorrect."
        />
      </div>
    );
  }

  const supabase = await createClient();
  const [{ data: categories }, { data: departments }, { data: profiles }, { data: workflows }, { data: templates }] =
    await Promise.all([
      supabase
        .from('document_categories')
        .select('*')
        .eq('is_active', true)
        .order('display_name'),
      supabase.from('departments').select('id, name').eq('is_active', true).order('name'),
      supabase
        .from('profiles')
        .select('id, first_name, last_name')
        .eq('status', 'active')
        .order('last_name', { ascending: true })
        .limit(200),
      supabase
        .from('document_workflows')
        .select('category_id, name')
        .eq('is_active', true),
      supabase
        .from('document_templates')
        .select('id, name, category_id, department_id, title_template')
        .eq('is_active', true)
        .order('name'),
    ]);

  const workflowHints: Record<string, string> = {};
  for (const w of workflows ?? []) {
    if (!workflowHints[w.category_id]) workflowHints[w.category_id] = w.name;
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="New document"
        description="Create a draft, upload the file, then submit it into the configured approval and signing workflow."
        breadcrumb={[{ label: 'Documents', href: '/documents' }]}
      />
      <Card>
        <CardContent className="p-6">
          <NewDocumentForm
            userId={user.id}
            categories={(categories ?? []) as DocumentCategoryRecord[]}
            departments={departments ?? []}
            profiles={(profiles ?? []).map((p) => ({
              id: p.id,
              name: `${p.first_name} ${p.last_name}`,
            }))}
            workflowHints={workflowHints}
            templates={templates ?? []}
          />
        </CardContent>
      </Card>
    </div>
  );
}
