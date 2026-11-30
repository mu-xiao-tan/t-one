import type { SchedulerConfig } from '@nocobase/app-plugin-scheduler/server';
import { defineAppConfig, envString, type AppConfigFactory } from '@nocobase/app-server/config';

const scheduler: AppConfigFactory<SchedulerConfig> = defineAppConfig({
  defaults: {},
  env: {
    SCHEDULER_JOBS: envString('jobs', {
      description: '排程使用的任务配置；未设置时使用 jobs.default。',
      required: false,
    }),
  },
});

export default scheduler;
