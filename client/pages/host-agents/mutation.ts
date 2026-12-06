import { ApiClientError, PendingSubmissionError, useApiClient, useClientApplication, useSubmission } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useState } from 'react';
import { announceDataChange } from '#hooks/use-data-changes';
import { hostAgentPath, type HostAgent, type WithData } from './model.js';

export function useAgentMutation<Input, Output = HostAgent>(
  serverId: string,
  action: 'revoke' | 'config' | 'update' | 'monitoring',
) {
  const api = useApiClient();
  const { runtime } = useClientApplication();
  const { session } = useAuthentication();
  const path = hostAgentPath(serverId);
  const scope = action === 'monitoring' ? `${path}/monitoring/policy` : path;
  const submission = useSubmission({ scope: `${runtime.basename}:${session?.user.id}:${path}:${action}` });
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState<{ readonly input: Input }>();

  async function run(input: Input) {
    if (submission.submitting) return undefined;
    setError(undefined);
    try {
      const result = await submission.run(input, (key, signal, snapshot) => {
        setAttempt({ input: snapshot });
        return api.request<WithData<Output>, Input>({
          path: `${path}/${action}`,
          method: action === 'revoke' ? 'POST' : 'PUT',
          json: snapshot,
          signal,
          headers: { 'Idempotency-Key': key },
        });
      });
      if (result) {
        announceDataChange({ scopes: [scope], results: { [scope]: result } });
        return result.data;
      }
    } catch (failure) {
      setError(failure);
      announceDataChange({ scopes: [scope] });
    }
    return undefined;
  }

  return { busy: submission.submitting, pending: submission.pending, error, attempt, run };
}

export function mutationError(error: unknown, pending = false, config = false) {
  if (!error) return undefined;
  if (error instanceof PendingSubmissionError) return 'hostAgents.errors.original';
  if (error instanceof ApiClientError) {
    if (error.reason === 'OPERATION_EXPIRED') return 'inventory.errors.expired';
    if (error.reason === 'HOST_AGENT_PREVIEW_UPDATES_REQUIRED') return 'hostAgents.errors.previewUpdatesRequired';
    if (error.reason === 'HOST_AGENT_STABLE_UPDATES_REQUIRED') return 'hostAgents.errors.stableUpdatesRequired';
    if (error.status === 401) return 'listFeedback.unauthenticated';
    if (error.status === 403) return 'inventory.errors.forbidden';
    if (error.status === 404) return 'inventory.errors.notFound';
    if (error.status === 409) return config ? 'hostAgents.errors.conflict' : 'inventory.errors.conflict';
    if (error.status === 400) return 'inventory.errors.invalid';
  }
  return pending ? 'hostAgents.errors.uncertain' : 'hostAgents.errors.failed';
}
