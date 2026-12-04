import { AgentPanel } from './panel.js';
import { AgentWorkspace } from './workspace.js';

export default function AgentMonitoringPage() {
  return <AgentWorkspace page='monitoring'>{(server) => <AgentPanel serverId={server.id} workspace='monitoring' />}</AgentWorkspace>;
}
