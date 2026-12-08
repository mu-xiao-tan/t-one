import { useTranslation } from '@nocobase/i18n/client';
import { StatusBadge } from '#components/status-badge';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '#components/ui/card';
import type { DockerInventoryView } from '../../../server/routes/agent-docker-schemas.js';
import { AgentStamp } from '../host-agents/status.js';
import { DockerConfirmDialog, DockerPolicyDialog } from './mutations.js';

export type DockerObservedRow = DockerInventoryView['containers'][number];

export function DockerContainerCard({ row, path, canUpdate, stale }: {
  readonly row: DockerObservedRow; readonly path: string; readonly canUpdate: boolean; readonly stale: boolean;
}) {
  const { t } = useTranslation();
  const policyEditable = row.window !== null || (!stale && (row.eligibility === 'eligible' || row.eligibility === 'upToDate'));
  const manual = !stale && row.eligibility === 'eligible' && row.remoteDigest !== null;
  const check = row.imageCheck;
  return (
    <li className='min-w-0'>
      <Card className='h-full min-w-0'>
        <CardHeader>
          <CardTitle className='wrap-anywhere'>{row.name}</CardTitle>
          {row.project && row.service ? <p className='text-sm wrap-anywhere text-muted-foreground'>{row.project} / {row.service}</p> : null}
          <div className='flex flex-wrap gap-2'>
            <StatusBadge size='sm' tone={row.status === 'running' ? 'success' : 'neutral'}>{t(`agentDocker.status.${row.status}`)}</StatusBadge>
            <StatusBadge size='sm' tone={row.health === 'healthy' ? 'success' : row.health === 'unhealthy' ? 'warning' : 'neutral'}>{t(`agentDocker.health.${row.health}`)}</StatusBadge>
          </div>
        </CardHeader>
        <CardContent className='space-y-3'>
          <dl className='space-y-2 text-sm'>
            <DockerDatum label={t('agentDocker.image')} value={row.image} />
            <DockerDatum label={t('agentDocker.currentImage')} value={row.installedDigest ?? row.sourceId} />
            {row.candidateImage ? <DockerDatum label={t('agentDocker.candidateImage')} value={row.candidateImage} /> : null}
            <DockerDatum label={t('agentDocker.remoteDigest')} value={row.remoteDigest ?? t('inventory.emptyValue')} />
          </dl>
          <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-sm'>
            <StatusBadge size='sm' tone={check?.status === 'current' ? 'success' : check?.status === 'different' || check?.status === 'failed' ? 'warning' : 'neutral'}>
              {t(`agentDocker.imageCheck.${check?.status ?? 'notReported'}`)}
            </StatusBadge>
            {check?.checkedAt ? <span className='text-muted-foreground'>{t('agentDocker.imageCheck.last')} <AgentStamp value={check.checkedAt} /></span> : null}
          </div>
          <p className='text-sm text-muted-foreground'>{t(`agentDocker.eligibility.${row.eligibility}`)}</p>
          <p className='text-sm text-muted-foreground'>
            {row.window ? t('agentDocker.policy.scheduled', row.window) : t('agentDocker.policy.disabled')}
          </p>
        </CardContent>
        {canUpdate && (policyEditable || manual) ? <CardFooter className='flex flex-wrap gap-2'>
          {policyEditable ? <DockerPolicyDialog path={path} row={row} allowEnable={!stale && ['eligible', 'upToDate'].includes(row.eligibility)} /> : null}
          {manual && row.remoteDigest ? <DockerConfirmDialog path={path} row={row} digest={row.remoteDigest} /> : null}
        </CardFooter> : null}
      </Card>
    </li>
  );
}

function DockerDatum({ label, value }: { readonly label: string; readonly value: string }) {
  return <div><dt className='font-medium'>{label}</dt><dd className='font-mono text-xs wrap-anywhere text-muted-foreground'>{value}</dd></div>;
}
