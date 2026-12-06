import type { UserAdministrationService } from '@nocobase/app-plugin-authentication';
import type { AppAuthorization } from '@nocobase/app-plugin-authorization/server';
import type { NotificationService, NotificationStatusSnapshot, NotificationTemplateDefinition } from '@nocobase/app-plugin-notification/server';
import type { DatabaseManager } from '@nocobase/db';
import { ApiError } from '@nocobase/app-server/router';
import { inventory } from '../../shared/inventory.js';
import { bindingCollection } from './host-agent-lifecycles.js';
import InventoryService from './inventory.js';

const events = 'infraHostMonitorEvents';
const policies = 'infraHostMonitorPolicies';
const serverCollection = inventory.servers.collection;
const sendPageSize = 100;
const sourceType = 'infraBook.hostMonitoring';
const kindIds = { fault: `${sourceType}Fault`, recovered: `${sourceType}Recovered` } as const;
type PendingEvent = { id: string; serverId: string; bindingId: string; key: string; state: keyof typeof kindIds };

const message = {
  'en-US': {
    fault: { title: 'Host monitoring alert', body: 'A monitoring check detected a problem. Open the server to review its monitoring history.' },
    recovered: { title: 'Host monitoring recovery', body: 'A monitoring check returned to normal. Open the server to review its monitoring history.' },
  },
  'zh-CN': {
    fault: { title: '主机监控告警', body: '监控检测到异常。请打开服务器查看监控记录。' },
    recovered: { title: '主机监控已恢复', body: '监控检测已恢复正常。请打开服务器查看监控记录。' },
  },
} as const;

const text = (key: string, defaultValue: string) => ({ ns: 't-one', key: `hostAgents.monitoring.notification.${key}`, defaultValue });
export const monitoringAlertKinds: readonly NotificationTemplateDefinition[] = (['fault', 'recovered'] as const).map((state) => ({
  id: kindIds[state], contributor: 't-one', contributorLabel: text('category', 'Host monitoring'),
  category: text('category', 'Host monitoring'), categoryKey: 'host-monitoring',
  name: text(state, message['en-US'][state].title),
  trigger: text('trigger', 'A confirmed monitoring fault or recovery.'),
  recipients: text('recipients', 'The server’s current, active assignee with access to the server.'),
  businessRule: text('rule', 'The server must opt in. Notices go only to the in-app inbox.'),
  languagePolicy: text('language', 'Uses the recipient’s saved language when available.'),
  locales: ['en-US', 'zh-CN'], variables: [], channels: { 'in-app': 'required' }, sample: {},
  content: ({ locale }) => message[locale === 'zh-CN' ? 'zh-CN' : 'en-US'][state],
}));

async function eligibleOwner(db: DatabaseManager, authz: AppAuthorization, users: UserAdministrationService,
  inventoryService: InventoryService, event: PendingEvent) {
  const { bindingId, serverId } = event;
  const assignmentId = event.key.startsWith('check:') ? event.key.slice('check:'.length) : undefined;
  if (assignmentId && !(await db.query().selectFrom('infraAgentCheckAssignments as assignment')
    .innerJoin('infraAgentChecks as check', 'assignment.checkId', 'check.id')
    .where('assignment.id', '=', assignmentId).where('assignment.serverId', '=', serverId)
    .where('assignment.notify', '=', true).where('check.enabled', '=', true).exists())) return;
  const owners = db.query().selectFrom(`${serverCollection} as server`)
    .innerJoin(`${bindingCollection} as binding`, 'binding.activeServerId', 'server.id')
    .innerJoin(`${policies} as policy`, 'policy.serverId', 'server.id')
    .where('server.id', '=', serverId).where('binding.id', '=', bindingId).where('binding.status', '=', 'active')
    .where('policy.notify', '=', true);
  const owner = await (assignmentId ? owners : owners.where('binding.os', '=', 'linux')).value<string | null>('server.assigneeId');
  const user = owner ? await users.get(owner) : undefined;
  if (!user || user.kind !== 'person' || user.disabledAt !== null) return;
  const principal = { type: 'user', id: user.id };
  const access = authz.for({ principal, subjects: [{ type: 'authenticated', id: '*' }, ...await authz.subjects.resolveFor(principal)] });
  try {
    const { read } = await inventoryService.requireAction(access, 'servers', 'view');
    if (!read || (read !== true && !(read.fields && read.fields.includes('id')))) return;
    const row = await db.repository(serverCollection).withPolicy({ read, create: false, update: false, delete: false })
      .findOne({ filter: { id: serverId }, select: (select) => select.fields('id') });
    if (row?.id === serverId) return user.id;
  } catch (error) {
    if (!(error instanceof ApiError) || (error.status !== 'NOT_FOUND' && error.status !== 'PERMISSION_DENIED')) throw error;
  }
}

async function settle(db: DatabaseManager, id: string, snapshot?: NotificationStatusSnapshot) {
  const accepted = snapshot?.deliveries.some(({ channelType, status }) => channelType === 'in-app' && status === 'accepted');
  if (!accepted && snapshot && !snapshot.terminal) return;
  // `delivered` means accepted by the native inbox, not merely submitted. A canceled or definitive failed
  // notification no longer has delivery intent; its original event remains visible in monitoring history.
  await db.query().updateTable(events).set(accepted ? { delivered: true } : { notify: false })
    .where('id', '=', id).where('notify', '=', true).where('delivered', '=', false).execute();
}

/** Reconcile native deliveries first, then submit each pending event once from its own durable ID. */
export async function submitMonitoringAlerts(db: DatabaseManager, authz: AppAuthorization, users: UserAdministrationService,
  notifications: NotificationService) {
  const inventoryService = new InventoryService(db, authz);
  let cursor = '';
  let failures = 0;
  for (;;) {
    const rows = await db.query().selectFrom(events)
      .where('notify', '=', true).where('delivered', '=', false).where('id', '>', cursor)
      .orderBy('id').limit(sendPageSize).select(['id', 'serverId', 'bindingId', 'key', 'state']).execute<PendingEvent>();
    for (const event of rows) {
      try {
        const idempotencyKey = `${sourceType}:${event.id}`;
        let snapshot = await notifications.getByIdempotencyKey(idempotencyKey);
        if (!snapshot) {
          const owner = await eligibleOwner(db, authz, users, inventoryService, event);
          if (!owner) {
            await settle(db, event.id);
            continue;
          }
          try {
            await notifications.notify(kindIds[event.state], {
              to: [owner], idempotencyKey, source: { type: sourceType, referenceId: event.id },
              target: { type: 'route', path: `/servers/${encodeURIComponent(event.serverId)}` },
            });
          } catch {
            // The native transaction may have committed before the call failed. Never mint a different send key.
            snapshot = await notifications.getByIdempotencyKey(idempotencyKey);
            if (!snapshot) throw new Error('Monitoring notification submission could not be confirmed.');
          }
          snapshot ??= await notifications.getByIdempotencyKey(idempotencyKey);
          if (!snapshot) throw new Error('Monitoring notification submission was not found in the notification log.');
        }
        await settle(db, event.id, snapshot);
      } catch {
        // Keep pending failures for the next scheduled run without logging recipients or provider diagnostics.
        failures += 1;
      }
    }
    const last = rows.at(-1);
    if (!last || rows.length < sendPageSize) break;
    cursor = last.id;
  }
  if (failures) throw new Error(`Could not reconcile ${failures} host monitoring notification(s).`);
}
