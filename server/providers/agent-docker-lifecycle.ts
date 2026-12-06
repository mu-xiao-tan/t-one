import { defineLifecycle, type LifecycleRecord } from '@nocobase/lifecycle';
import type { DockerJobStatus } from '../routes/agent-docker-schemas.js';

export const dockerJobCollection = 'infraAgentDockerJobs';
export const dockerLifecycle = defineLifecycle<{ record: LifecycleRecord; state: DockerJobStatus }>({
  name: 'agentDockerUpdate', key: 'agentDockerUpdate', version: 1, collection: dockerJobCollection,
  definitionField: 'lifecycleDefinition', initial: 'waiting',
  states: [
    'waiting', 'updating', { name: 'succeeded', final: true }, { name: 'rolledBack', final: true },
    { name: 'failed', final: true }, { name: 'expired', final: true },
  ],
  transitions: {
    claim: { from: 'waiting', to: 'updating', manual: false },
    succeeded: { from: 'updating', to: 'succeeded', manual: false },
    rolledBack: { from: 'updating', to: 'rolledBack', manual: false },
    failed: { from: 'updating', to: 'failed', manual: false },
    expire: { from: ['waiting', 'updating'], to: 'expired', manual: false },
  },
});
