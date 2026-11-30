import { authenticationToken, type AuthEnv } from '@nocobase/app-plugin-authentication';
import { authorizationToken, type AuthorizationEnv } from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import { apiErrorResponses, apiValidator, dataResponse, defineApiRoutes, describeRoute, listResponse } from '@nocobase/app-server/router';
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
const user = z.object({ id: z.string(), label: z.string() });
const paged = z.object({ hasMore: z.boolean() });
const historyItem = z.object({
  id: z.uuid(), localDate: z.iso.date(), localTime: z.string(), createdAt: z.iso.datetime(),
  inboxStatus: dispatchStatusSchema, emailStatus: dispatchStatusSchema,
});
const digest = z.object({
  date: z.iso.date(),
  items: z.array(z.object({ kind: reminderKindSchema, id: z.uuid(), label: z.string(), expiresAt: z.iso.date(), offsetDays: z.int() })),
  hasMore: z.boolean(),
});

function allowed(action: 'read' | 'configure') {
  return createMiddleware<Env>(async (context, next) => {
    await context.var.authz.require({ resource: settingsResource, action });
    await next();
  });
}

export default defineApiRoutes((app: Application) => {
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const service = app.container.resolve(inventoryRemindersToken);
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
    apiValidator('query', pageQuery),
    async (context) => context.json(await service.history(context.req.valid('query').page)),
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
