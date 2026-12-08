import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, Outlet, useSearchParams } from 'react-router';
import { DataTable } from '#components/data-table';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { Button } from '#components/ui/button';
import { AccessFeedback, ReadFeedback } from '../inventory/feedback.js';
import { useInventoryAccess } from '../inventory/model.js';
import { CheckOperation, type CheckOperationKind } from './operation.js';
import { CheckBadge } from './status.js';
import {
  checkApi, checkPageSize, checkRoot, pagedCheckPath, targetLabel, useCheckRead, useConfigureChecks,
  type Candidate, type Check, type CheckList, type WithData,
} from './model.js';
import { CheckTrendOverview } from './trend.js';

export default function AgentChecksPage() {
  const { t } = useTranslation();
  const [search, setSearch] = useSearchParams();
  const pageParam = Number(search.get('page') ?? 1);
  const page = Number.isInteger(pageParam) && pageParam >= 1 && pageParam <= 10_000 ? pageParam : 1;
  const view = useInventoryAccess('servers', 'view');
  const configure = useConfigureChecks();
  const read = useCheckRead<CheckList<Check>>(pagedCheckPath(checkApi, page), view.can, true);
  const targets = useCheckRead<WithData<Candidate[]>>(`${checkApi}/targets`, view.can && configure.can, true);
  const [operation, setOperation] = useState<{ record: Check; kind: CheckOperationKind }>();
  const state = { pageIndex: page - 1, pageSize: checkPageSize };
  const location = (suffix: string) => ({ pathname: `${checkRoot}/${suffix}`, search: search.toString() });
  const hasTargets = Boolean(targets.data?.data.length && !targets.error);
  const columns: ColumnDef<Check>[] = [
    { id: 'label', header: t('agentChecks.label'), cell: ({ row: { original } }) => <RecordLink className='wrap-anywhere' to={location(original.id)}>{original.label}</RecordLink> },
    { id: 'target', header: t('agentChecks.target'), cell: ({ row: { original } }) => <code className='text-xs wrap-anywhere'>{targetLabel(original.target)}</code> },
    { id: 'status', header: t('agentChecks.statusTitle'), cell: ({ row: { original } }) => <CheckBadge status={original.status} /> },
    { id: 'agents', header: t('agentChecks.agents'), cell: ({ row: { original } }) => original.recipients.length },
    ...(configure.can ? [{ id: 'actions', header: () => <span className='sr-only'>{t('inventory.rowActions')}</span>, cell: ({ row: { original } }) => original.canManage ? (
      <RowActions label={t('inventory.rowActions')} actions={[
        { key: 'edit', label: t('agentChecks.editAction'), render: <Link to={location(`${original.id}/edit`)} /> },
        { key: 'toggle', label: t(original.enabled ? 'agentChecks.pause' : 'agentChecks.resume'), onClick: () => setOperation({ kind: 'toggle', record: original }) },
        { key: 'delete', label: t('agentChecks.delete'), destructive: true, onClick: () => setOperation({ kind: 'delete', record: original }) },
      ]} />
    ) : null } satisfies ColumnDef<Check>] : []),
  ];
  return (
    <PageContainer>
      <PageHeader eyebrow={t('hostAgents.workspace.group')} title={t('agentChecks.title')} description={t('agentChecks.description')} actions={view.can && configure.can && hasTargets ? (
        <Button nativeButton={false} render={<Link to={location('new')} />}><Plus aria-hidden='true' />{t('agentChecks.new')}</Button>
      ) : undefined} />
      {!view.can ? <AccessFeedback access={view} /> : read.error || !read.data ? <ReadFeedback error={read.error} retry={read.reload} /> : (
        <>
          <DataTable columns={columns} data={read.data.data} getRowId={({ id }) => id} manualPagination paginationState={state}
            rowCount={read.data.meta.total} pageSizeOptions={[checkPageSize]} showSelectedCount={false} emptyMessage={t('agentChecks.empty')} pinActions
            onPaginationChange={(updater) => {
              const next = typeof updater === 'function' ? updater(state) : updater;
              setSearch((old) => { const query = new URLSearchParams(old); query.set('page', String(next.pageIndex + 1)); return query; });
            }} renderCard={({ original }, card) => (
              <div className='min-w-0 space-y-2'>
                <div className='flex items-start justify-between gap-2'><RecordLink className='wrap-anywhere' to={location(original.id)}>{original.label}</RecordLink>{card.actions}</div>
                <p className='font-mono text-xs wrap-anywhere'>{targetLabel(original.target)}</p>
                <div className='flex flex-wrap items-center gap-2 text-xs'><CheckBadge status={original.status} />{t('agentChecks.visibleAgentCount', { count: original.recipients.length })}</div>
              </div>
            )} />
          <CheckTrendOverview checks={read.data.data} />
        </>
      )}
      {view.can && configure.can && targets.error ? <ReadFeedback error={targets.error} retry={targets.reload} /> : null}
      {view.can && configure.can && targets.data?.data.length === 0 && !targets.error ? <p className='text-sm text-muted-foreground'>{t('agentChecks.noTargets')}</p> : null}
      {operation && configure.can && view.can ? <CheckOperation key={`${operation.record.id}/${operation.kind}`} {...operation} close={() => setOperation(undefined)} /> : null}
      <Outlet />
    </PageContainer>
  );
}
