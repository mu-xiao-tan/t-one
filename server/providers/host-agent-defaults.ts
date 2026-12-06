import { isUniqueConstraintViolation, type DatabaseConnection, type RepositoryRecord } from '@nocobase/db';
import { z } from 'zod';
import { checkRetentionSchema, defaultRetention, retentionSchema } from '../../shared/monitoring-retention.js';
import { agentError, maxConfigRevision } from './host-agent-state.js';

const settingsKey = 'monitoring';
const collection = 'infraAgentDefaults';
const settings = z.strictObject({
  heartbeatSeconds: z.number().int().min(5).max(3_600).nullable(),
  hostRetention: retentionSchema,
  checkRetention: checkRetentionSchema,
});
const revision = z.number().int().min(0).max(maxConfigRevision);
export const agentDefaultsInput = settings.extend({ expectedRevision: revision });
export const agentDefaultsResponse = settings.extend({ revision });
type Defaults = z.infer<typeof agentDefaultsResponse>;
type Row = RepositoryRecord & Defaults;

export async function readAgentDefaults(tx: DatabaseConnection): Promise<Defaults> {
  const row = await tx.repository<Row>(collection).findOne({ filter: { id: settingsKey } });
  if (!row) return { revision: 0, heartbeatSeconds: null, hostRetention: [...defaultRetention], checkRetention: [...defaultRetention] };
  const { revision, heartbeatSeconds, hostRetention, checkRetention } = row;
  return { revision, heartbeatSeconds, hostRetention, checkRetention };
}

export async function saveAgentDefaults(tx: DatabaseConnection, { expectedRevision, ...settings }: z.infer<typeof agentDefaultsInput>) {
  const conflict = () => agentError('ABORTED', 'HOST_AGENT_DEFAULTS_CHANGED', 'The shared Agent defaults changed; reload before saving.');
  const current = await readAgentDefaults(tx);
  if (expectedRevision !== current.revision) throw conflict();
  if (current.revision === maxConfigRevision) throw agentError('FAILED_PRECONDITION', 'HOST_AGENT_CONFIG_LIMIT', 'No further revisions can be created.');
  const values = { ...settings, revision: current.revision + 1 };
  const repo = tx.repository<Row>(collection);
  if (current.revision === 0) {
    try {
      await repo.createOne({ values: { id: settingsKey, ...values } });
    } catch (error) {
      if (isUniqueConstraintViolation(error)) throw conflict();
      throw error;
    }
  } else {
    const result = await repo.updateMany({ filter: { id: settingsKey, revision: current.revision }, values });
    if (result.updatedCount !== 1) throw conflict();
  }
  return { previousHeartbeat: current.heartbeatSeconds, values };
}
