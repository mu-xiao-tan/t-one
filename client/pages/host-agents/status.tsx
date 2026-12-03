import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { StatusBadge } from '#components/status-badge';
import type { AgentConnection, AgentSummary, AgentUpdateStatus } from './model.js';

const connectionTones = {
  unbound: 'neutral',
  pending: 'info',
  online: 'success',
  offline: 'warning',
  revoked: 'neutral',
} as const satisfies Record<AgentConnection, string>;

const updateTones = {
  waiting: 'info',
  updating: 'info',
  pendingStart: 'info',
  succeeded: 'success',
  rolledBack: 'warning',
  failed: 'warning',
  paused: 'neutral',
  unknown: 'warning',
} as const satisfies Record<AgentUpdateStatus, string>;

export function AgentStateBadge({ state }: { readonly state: AgentConnection }) {
  const { t } = useTranslation();
  return <StatusBadge tone={connectionTones[state]} size='sm'>{t(`hostAgents.connection.${state}`)}</StatusBadge>;
}

export function AgentUpdateBadge({ status }: { readonly status: AgentUpdateStatus }) {
  const { t } = useTranslation();
  return <StatusBadge tone={updateTones[status]} size='sm'>{t(`hostAgents.update.status.${status}`)}</StatusBadge>;
}

export function AgentStamp({ value }: { readonly value: string | null }) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  if (!value) return t('inventory.emptyValue');
  const date = new Date(value);
  return <time dateTime={value}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(date)}</time>;
}

export function AgentSummaryValue({ agent, unavailable = false }: { readonly agent: AgentSummary | undefined; readonly unavailable?: boolean }) {
  const { t } = useTranslation();
  if (!agent) return <span className='text-muted-foreground'>{t(unavailable ? 'hostAgents.unavailable' : 'inventory.emptyValue')}</span>;
  return (
    <div className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1'>
      <AgentStateBadge state={agent.state} />
      {agent.version ? <span className='font-mono text-xs text-muted-foreground wrap-anywhere'>{agent.version}</span> : null}
    </div>
  );
}
