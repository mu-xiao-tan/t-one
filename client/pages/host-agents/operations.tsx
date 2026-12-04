import { AgentPanel } from './panel.js';
import { AgentWorkspace } from './workspace.js';

export default function AgentOperationsPage() {
  return <AgentWorkspace page='operations'>{(server) => <AgentPanel serverId={server.id} workspace='operations' />}</AgentWorkspace>;
}
