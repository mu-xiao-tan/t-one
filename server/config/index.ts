import { defineAuditConfig, type AuditConfig } from '@nocobase/audit';
import type { NotificationConfig } from '@nocobase/app-plugin-notification/server';
import type { SchedulerConfig } from '@nocobase/app-plugin-scheduler/server';
import mailers from './mailers.js';
import {
  defaultAppConfigs,
  type AppConfigFactory,
} from '@nocobase/app-server/config';
import auth from './auth.js';
import authorization from './authorization.js';
import secrets from './secrets.js';
import session from './session.js';
import server from './server.js';
import spa from './spa.js';
import logging from './logging.js';
import drive from './drive.js';
import concurrency from './concurrency.js';
import queue from './queue.js';
import messageBroker from './message-broker.js';
import jobs from './jobs.js';
import caching from './caching.js';
import realtime from './realtime.js';
import i18n from './i18n.js';
import app from './app.js';
import api from './api.js';
import database from './database.js';
import snowflake from './snowflake.js';
import users from './users.js';
import notification from './notification.js';
import scheduler from './scheduler.js';

const audit = defineAuditConfig();

const defaultConfigs: AppConfigFactory<{
  mailers: ReturnType<typeof mailers>;
  auth: ReturnType<typeof auth>;
  authorization: ReturnType<typeof authorization>;
  secrets: ReturnType<typeof secrets>;
  session: ReturnType<typeof session>;
  server: ReturnType<typeof server>;
  spa: ReturnType<typeof spa>;
  logging: ReturnType<typeof logging>;
  drive: ReturnType<typeof drive>;
  concurrency: ReturnType<typeof concurrency>;
  queue: ReturnType<typeof queue>;
  messageBroker: ReturnType<typeof messageBroker>;
  jobs: ReturnType<typeof jobs>;
  caching: ReturnType<typeof caching>;
  realtime: ReturnType<typeof realtime>;
  i18n: ReturnType<typeof i18n>;
  app: ReturnType<typeof app>;
  api: ReturnType<typeof api>;
  audit: AuditConfig;
  database: ReturnType<typeof database>;
  snowflake: ReturnType<typeof snowflake>;
  users: ReturnType<typeof users>;
  notification: NotificationConfig;
  scheduler: SchedulerConfig;
}> = defaultAppConfigs({
  mailers,
  auth,
  authorization,
  secrets,
  session,
  server,
  spa,
  logging,
  drive,
  concurrency,
  queue,
  messageBroker,
  jobs,
  caching,
  realtime,
  i18n,
  app,
  api,
  audit,
  database,
  snowflake,
  users,
  notification,
  scheduler,
});

export default defaultConfigs;
