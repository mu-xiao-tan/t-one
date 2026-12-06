import { useTranslation } from '@nocobase/i18n/client';
import { StatusBadge } from '#components/status-badge';
import type { CheckStatus } from './model.js';

const tones = { up: 'success', down: 'warning', partial: 'warning', unknown: 'info', unreported: 'neutral', offline: 'warning', paused: 'neutral' } as const;

export function CheckBadge({ status }: { readonly status: CheckStatus }) {
  const { t } = useTranslation();
  return <StatusBadge size='sm' tone={tones[status]}>{t(`agentChecks.status.${status}`)}</StatusBadge>;
}
