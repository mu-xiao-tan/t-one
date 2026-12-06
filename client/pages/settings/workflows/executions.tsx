import { DockerWorkflowExecutions } from '../../agent-docker/history.js';
import { AgentHistoryList } from '../../host-agents/history.js';
import { hostAgentApi } from '../../host-agents/model.js';
import { SettingsModulePage } from '../settings-module-page.js';

export default function WorkflowExecutionsPage() {
  return (
    <SettingsModulePage>
      <AgentHistoryList path='hostAgentWorkflows/executions' scope={hostAgentApi} workflow />
      <DockerWorkflowExecutions />
    </SettingsModulePage>
  );
}
