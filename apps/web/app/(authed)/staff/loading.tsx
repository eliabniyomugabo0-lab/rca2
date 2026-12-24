import { PageHeader } from '@/components/shared/page-header';
import { Card, CardContent } from '@/components/ui/card';
import { TableSkeleton } from '@/components/ui/feedback';

/** Route-level skeleton — keeps the header stable while the directory loads. */
export default function StaffLoading() {
  return (
    <div className="space-y-6">
      <PageHeader title="Staff Directory" description="Manage and view all RCA staff members" />
      <Card>
        <CardContent className="p-0">
          <TableSkeleton rows={6} columns={3} />
        </CardContent>
      </Card>
    </div>
  );
}
