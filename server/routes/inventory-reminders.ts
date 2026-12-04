import { authenticationToken, userAdministrationServiceToken, type AuthEnv } from '@nocobase/app-plugin-authentication';
import { authorizationToken, type AuthorizationEnv } from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import { apiErrorResponses, apiValidator, dataResponse, defineApiRoutes, describeRoute, executeIdempotentMutation, listResponse, repositoryIdempotencyToken } from '@nocobase/app-server/router';
import { NOTIFICATION_PROVIDER_ERROR_CATEGORIES } from '@nocobase/app-plugin-notification/server';
import { databaseManagerToken } from '@nocobase/db';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { inventoryRemindersToken } from '../providers/inventory-reminders.js';
import { dispatchStatusSchema } from '../providers/inventory-reminders-delivery.js';
import { policyError, reminderChannels, reminderKindSchema, reminderPolicyInput, reminderPolicyView, remindersSettingsId } from '../providers/inventory-reminders-policy.js';

type Env = AuthEnv & AuthorizationEnv;
const tags = ['InventoryReminders'];
const root = '/inventoryReminders';
const settingsResource = { type: 'settings', id: remindersSettingsId } as const;
const usersPermission = { resource: { type: 'user', id: '*' }, action: 'read' } as const;
const page = z.coerce.number().int().min(1).max(10_000).default(1);
const pageQuery = z.strictObject({ page });
const usersQuery = z.strictObject({ page, q: z.string().trim().max(100).default('') });
const digestParams = z.strictObject({ id: z.uuid() });
const digestQuery = pageQuery.extend({ channel: z.enum(reminderChannels).default('inbox') });
const historyQuery = pageQuery.extend({ kind: reminderKindSchema.optional(), resourceId: z.uuid().optional(), status: dispatchStatusSchema.optional() })
  .refine(({ kind, resourceId }) => !resourceId || kind, { path: ['kind'], message: 'Select a resource type to filter by resource.' });
const resourceQuery = usersQuery.extend({ kind: reminderKindSchema });
const retryParams = digestParams.extend({ deliveryId: z.uuid() });
const retryInput = z.strictObject({ attemptCount: z.int().positive(), updatedAt: z.iso.datetime(), reason: z.string().trim().min(1).max(500) });
const operationHeader = z.object({ 'idempotency-key': z.string().min(1) });
const scanResult = z.object({
  status: z.enum(['disabled', 'notDue', 'alreadyScanned', 'planned', 'policyChanged']),
  events: z.int().nonnegative().nullable(), summaries: z.int().nonnegative().nullable(),
});
const user = z.object({ id: z.string(), label: z.string() });
const paged = z.object({ hasMore: z.boolean() });
const historyItem = z.object({
  id: z.uuid(), localDate: z.iso.date(), localTime: z.string(), createdAt: z.iso.datetime(),
  inboxStatus: dispatchStatusSchema.nullable(), emailStatus: dispatchStatusSchema.nullable(),
});
const delivery = z.object({
  id: z.uuid(), channelName: z.string(), provider: z.string(), attemptCount: z.int().nonnegative(),
  status: z.enum(['pending', 'preparing', 'submitting', 'retrying', 'accepted', 'failed', 'unknown']),
  updatedAt: z.iso.datetime(), nextRunAt: z.iso.datetime().nullable(),
  errorCategory: z.enum(NOTIFICATION_PROVIDER_ERROR_CATEGORIES).nullable(),
});
const digestItem = z.object({ kind: reminderKindSchema, id: z.uuid(), label: z.string(), expiresAt: z.iso.date(), offsetDays: z.int() });
const digest = z.object({
  date: z.iso.date(),
  items: z.array(digestItem),
  hasMore: z.boolean(),
});
const historyDetail = digest.extend({
  id: z.uuid(), items: z.array(digestItem.extend({ channels: z.array(z.enum(reminderChannels)) })),
  channels: z.array(z.object({
    channel: z.enum(reminderChannels), status: dispatchStatusSchema,
    deliveries: z.array(delivery.extend({ retryable: z.boolean() })),
  })),
});

function allowed(action: 'read' | 'configure' | 'retry') {
  return createMiddleware<Env>(async (context, next) => {
    await context.var.authz.require({ resource: settingsResource, action });
    await next();
  });
}

export default defineApiRoutes((app: Application) => {
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const service = app.container.resolve(inventoryRemindersToken);
  const connection = app.container.resolve(databaseManagerToken).connection();
  const protection = app.container.resolve(repositoryIdempotencyToken);
  const users = app.container.resolve(userAdministrationServiceToken);
  const requirePerson = createMiddleware<Env>(async (context, next) => {
    const session = context.var.auth;
    if (!session || session.credential || (await users.get(session.user.id))?.kind !== 'person') {
      throw policyError('PERMISSION_DENIED', 'REMINDER_SESSION_REQUIRED', 'A signed-in person is required for reminder recovery.');
    }
    await next();
  });
  const router = new Hono<Env>();
  const authenticated = [auth.required(), authz.middleware()] as const;
  router.get(`${root}/policy`, ...authenticated, allowed('read'),
    describeRoute({ tags, operationId: 'inventoryReminderPolicy', summary: 'Read the expiry reminder policy', responses: { '200': dataResponse(reminderPolicyView), ...apiErrorResponses } }),
    async (context) => context.json({ data: await service.policy(await context.var.authz.can(usersPermission)) }),
  );
  router.put(`${root}/policy`, ...authenticated, allowed('configure'),
    describeRoute({ tags, operationId: 'replaceInventoryReminderPolicy', summary: 'Update the expiry reminder policy', responses: { '200': dataResponse(reminderPolicyView), ...apiErrorResponses } }),
    apiValidator('json', reminderPolicyInput),
    async (context) => {
      const body = context.req.valid('json');
      if (body.receivers !== undefined) await context.var.authz.require(usersPermission);
      return context.json({ data: await service.save(body, await context.var.authz.can(usersPermission)) });
    },
  );
  router.get(`${root}/staff`, ...authenticated, allowed('read'),
    describeRoute({ tags, operationId: 'inventoryReminderStaff', summary: 'Find eligible staff for expiry reminders', responses: { '200': listResponse(user, paged), ...apiErrorResponses } }),
    apiValidator('query', usersQuery),
    async (context) => {
      await context.var.authz.require(usersPermission);
      const { page: number, q } = context.req.valid('query');
      return context.json(await service.staff(q, number));
    },
  );
  router.get(`${root}/selectedStaff`, ...authenticated, allowed('read'),
    describeRoute({ tags, operationId: 'inventoryReminderSelectedStaff', summary: 'Read names of staff selected in the current policy', responses: { '200': dataResponse(z.array(user)), ...apiErrorResponses } }),
    async (context) => {
      await context.var.authz.require(usersPermission);
      const { receivers } = await service.policy(true);
      return context.json({ data: await service.staffLabels(receivers ?? []) });
    },
  );
  router.get(`${root}/history`, ...authenticated, allowed('read'),
    describeRoute({ tags, operationId: 'inventoryReminderHistory', summary: 'Read expiry reminder submission and delivery history', responses: { '200': listResponse(historyItem, paged), ...apiErrorResponses } }),
    apiValidator('query', historyQuery),
    async (context) => {
      const { page: number, ...filters } = context.req.valid('query');
      return context.json(await service.history.list(context.var.authz, number, filters));
    },
  );
  router.get(`${root}/historyResources`, ...authenticated, allowed('read'),
    describeRoute({ tags, operationId: 'inventoryReminderHistoryResources', summary: 'Find readable resources to filter expiry reminder history', responses: { '200': listResponse(user, paged), ...apiErrorResponses } }),
    apiValidator('query', resourceQuery),
    async (context) => {
      const { kind, page: number, q } = context.req.valid('query');
      return context.json(await service.history.resources(context.var.authz, kind, number, q));
    },
  );
  router.get(`${root}/history/:id`, ...authenticated, allowed('read'),
    describeRoute({ tags, operationId: 'inventoryReminderHistoryDetail', summary: 'Read visible digest items and matching delivery details', responses: { '200': dataResponse(historyDetail), ...apiErrorResponses } }),
    apiValidator('param', digestParams), apiValidator('query', pageQuery),
    async (context) => {
      const { authz: access } = context.var;
      const session = context.var.auth;
      const canRetry = Boolean(session && !session.credential && await access.can({ resource: settingsResource, action: 'retry' }) && (await users.get(session.user.id))?.kind === 'person');
      const data = await service.historyDetail(access, context.req.valid('param').id, context.req.valid('query').page, canRetry);
      if (!data) throw policyError('NOT_FOUND', 'REMINDER_DIGEST_NOT_FOUND', 'This reminder is not available.');
      return context.json({ data });
    },
  );
  router.post(`${root}/history/:id/deliveries/:deliveryId/retry`, ...authenticated, allowed('read'), allowed('retry'), requirePerson,
    describeRoute({ tags, operationId: 'inventoryReminderRetryDelivery', summary: 'Retry a confirmed failed inbox reminder delivery through Notifications', responses: { '200': dataResponse(delivery), ...apiErrorResponses } }),
    apiValidator('param', retryParams), apiValidator('json', retryInput),
    async (context) => {
      const { id, deliveryId } = context.req.valid('param');
      return context.json({ data: await service.retry(context.var.authz, id, deliveryId, context.req.valid('json')) });
    },
  );
  router.post(`${root}/scan`, ...authenticated, allowed('read'), allowed('configure'), requirePerson,
    describeRoute({ tags, operationId: 'inventoryReminderScanNow', summary: 'Scan the current expiry reminder schedule with duplicate submission protection', responses: { '200': dataResponse(scanResult), ...apiErrorResponses } }),
    apiValidator('header', operationHeader),
    async (context) => {
      const principal = await protection.principal(context);
      if (!principal) throw policyError('PERMISSION_DENIED', 'REMINDER_SESSION_REQUIRED', 'A signed-in person is required for reminder recovery.');
      const access = context.var.authz;
      const authorize = async () => {
        await access.require({ resource: settingsResource, action: 'read' });
        await access.require({ resource: settingsResource, action: 'configure' });
      };
      const { data, replayed } = await service.manualScan((execute) => executeIdempotentMutation({
        connection, principal, key: context.req.valid('header')['idempotency-key'], operation: 'inventoryReminders/scan',
        input: {}, authorize, authorizeReplay: authorize, execute,
      }));
      const { unrestricted } = await access.snapshot();
      context.header('Idempotency-Replayed', String(replayed));
      return context.json({ data: { ...data, events: unrestricted ? data.events : null, summaries: unrestricted ? data.summaries : null } });
    },
  );
  router.get(`${root}/digests/:id`, ...authenticated,
    describeRoute({ tags, operationId: 'inventoryReminderDigest', summary: 'Read a private expiry reminder summary', responses: { '200': dataResponse(digest), ...apiErrorResponses } }),
    apiValidator('param', digestParams), apiValidator('query', digestQuery),
    async (context) => {
      const session = context.var.auth;
      const { page: number, channel } = context.req.valid('query');
      const data = session && !session.credential && await service.digest(session.user.id, context.req.valid('param').id, number, channel);
      if (!data) throw policyError('NOT_FOUND', 'REMINDER_DIGEST_NOT_FOUND', 'This reminder is not available.');
      return context.json({ data });
    },
  );
  return new Hono().route('/', router);
});
