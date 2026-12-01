import { defineLifecycle, type LifecycleRecord } from '@nocobase/lifecycle';

export const bindingCollection = 'infraHostAgentBindings';
export const updateCollection = 'infraHostAgentUpdates';

export const bindingLifecycle = defineLifecycle<{
  record: LifecycleRecord;
  state: 'invited' | 'active' | 'revoked' | 'replaced';
}>({
  name: 'hostAgentBinding', key: 'hostAgentBinding', version: 1, collection: bindingCollection,
  definitionField: 'lifecycleDefinition', initial: 'invited',
  states: ['invited', 'active', { name: 'revoked', final: true }, { name: 'replaced', final: true }],
  transitions: {
    enroll: { from: 'invited', to: 'active', manual: false },
    revoke: { from: ['invited', 'active'], to: 'revoked' },
    replaceInvite: { from: 'invited', to: 'replaced' },
  },
});

export const deviceResults = ['updating', 'pendingStart', 'succeeded', 'rolledBack', 'failed'] as const;
export type DeviceResult = (typeof deviceResults)[number];
export type UpdateStatus = 'waiting' | 'paused' | DeviceResult;

export const updateLifecycle = defineLifecycle<{
  record: LifecycleRecord;
  state: UpdateStatus;
}>({
  name: 'hostAgentUpdate', key: 'hostAgentUpdate', version: 1, collection: updateCollection,
  definitionField: 'lifecycleDefinition', initial: 'waiting',
  states: [
    'waiting', 'updating', 'pendingStart', { name: 'succeeded', final: true },
    { name: 'rolledBack', final: true }, { name: 'failed', final: true }, { name: 'paused', final: true },
  ],
  transitions: {
    updating: { from: 'waiting', to: 'updating', manual: false },
    pendingStart: { from: ['waiting', 'updating'], to: 'pendingStart', manual: false },
    succeeded: { from: ['waiting', 'updating', 'pendingStart'], to: 'succeeded', manual: false },
    rolledBack: { from: ['waiting', 'updating', 'pendingStart'], to: 'rolledBack', manual: false },
    failed: { from: ['waiting', 'updating', 'pendingStart'], to: 'failed', manual: false },
    pause: { from: 'waiting', to: 'paused' },
  },
});
