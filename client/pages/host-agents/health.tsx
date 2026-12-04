import { AgentPanel } from './panel.js';
import { AgentWorkspace } from './workspace.js';

export default function AgentHealthPage() {
  return <AgentWorkspace page='health'>{(server) => <AgentPanel serverId={server.id} workspace='health' />}</AgentWorkspace>;
}
