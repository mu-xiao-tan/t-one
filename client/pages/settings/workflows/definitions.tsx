import type { LifecycleDescriptionView } from '@nocobase/lifecycle';
import { resolveListState } from '@nocobase/app-client';
import { useAuthorizationRevision } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useState } from 'react';
import { LifecycleDiagram } from '#components/lifecycle-diagram';
import { Button } from '#components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '#components/ui/card';
import { WorkflowDefinitionList } from '#extensions/nocobase-workflow-management/definition-list';
import { useListData } from '#hooks/use-list-data';
import type { WithData } from '../../host-agents/model.js';
import { SettingsModulePage } from '../settings-module-page.js';

export default function WorkflowDefinitionsPage() {
  const { t } = useTranslation();
  const identity = useAuthorizationRevision();
  const [selected, setSelected] = useState<string>();
  const read = useListData<WithData<readonly LifecycleDescriptionView[]>>('hostAgentWorkflows/definitions', { identity });
  const definitions = read.error ? [] : read.data?.data ?? [];
  const active = definitions.find(({ description }) => description.name === selected);
  const docker = active?.description.key === 'agentDockerUpdate';
  const definitionTitle = (key: string) => key === 'agentDockerUpdate' ? t('agentDocker.workflow.title')
    : t(`hostAgents.workflow.definition.${key}`, { defaultValue: key });
  return (
    <SettingsModulePage>
      <WorkflowDefinitionList
        rows={definitions.map(({ description }) => ({
          id: description.name,
          title: <Button type='button' variant='link' className='h-auto whitespace-normal p-0 text-left' aria-expanded={description.name === selected} onClick={() => setSelected((current) => current === description.name ? undefined : description.name)}>{definitionTitle(description.key)}</Button>,
          activity: description.version,
        }))}
        listState={resolveListState({ data: read.data, error: read.error }, definitions.length, false)}
        search={null}
        loaded={Boolean(read.data)}
        loading={read.loading}
        onRefresh={read.reload}
        labels={{ workflow: t('settings.workflows.definitions'), executionActivity: t('hostAgents.workflow.version'), executionCount: t('hostAgents.workflow.version') }}
      />
      {active ? <Card className='mt-4'>
        <CardHeader><CardTitle>{definitionTitle(active.description.key)}</CardTitle></CardHeader>
        <CardContent>
          <LifecycleDiagram
            description={active.description}
            ariaLabel={t('hostAgents.workflow.diagram')}
            direction='DOWN'
            autoHeight
            controls
            exitStates={docker ? ['rolledBack', 'failed', 'expired']
              : active.description.key === 'hostAgentUpdate' ? ['rolledBack', 'failed'] : ['revoked']}
            stateLabel={(state) => t(docker ? `agentDocker.job.${state.name}` : `hostAgents.workflow.state.${state.name}`, { defaultValue: state.title })}
            transitionLabel={(transition) => t(docker ? `agentDocker.workflow.transition.${transition.name}` : `hostAgents.history.action.${transition.name}`, { defaultValue: transition.title })}
            stateKind={(state) => state.name === active.description.initial ? 'start'
              : ['revoked', 'replaced', 'paused', 'rolledBack', 'failed', 'expired'].includes(state.name) ? 'negative'
              : state.final ? 'success' : 'work'}
          />
        </CardContent>
      </Card> : null}
    </SettingsModulePage>
  );
}
