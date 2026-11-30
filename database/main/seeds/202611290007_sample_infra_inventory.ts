import { defineSeed } from '@nocobase/db';

const server = 'c8fe1947-2032-4230-9641-4ffcfc17a657';
const domain = '4433551a-9561-45ca-856b-d88622f0b73f';
const deployment = '699e9f62-3a17-4dce-8e02-9946803ea86c';
const docker = '68cfbe2c-73d9-408d-b694-8c83b6f6e242';
const maintenance = '06094ccf-251c-4ce5-8d96-c1aa98da6aad';
const provider = '394d9d8a-aafd-4606-9d92-24b52dceb58f';

export default defineSeed({
  name: '202611290007_sample_infra_inventory',
  sample: true,
  async run({ repository }) {
    const updatedAt = new Date().toISOString();
    const providers = repository('infraServiceProviders');
    const servers = repository('infraServers');
    const domains = repository('infraDomains');
    const deployments = repository('infraDeployments');
    const dockers = repository('infraDockers');
    const maintenanceRecords = repository('infraServerMaintenance');

    if (!(await servers.exists({ filter: { id: server } }))) {
      const providerExists = await providers.exists({ filter: { id: provider } });
      await servers.createOne({ values: {
        id: server, name: '北站演示主机', providerId: providerExists ? provider : null,
        region: '演示区域', publicIps: ['192.0.2.42'], privateIps: ['10.42.0.12'],
        cpu: 4, memory: 8, disk: 120, os: 'Debian',
        openedAt: '2026-10-15', expiresAt: '2027-10-15', price: 120,
        notes: '演示站点的单机部署；公网地址使用保留文档网段。', updatedAt,
      } });
    }
    if (!(await domains.exists({ filter: (f) => f.or([f.string('id').eq(domain), f.string('domain').eq('resources.example.test')]) }))) {
      await domains.createOne({ values: {
        id: domain, domain: 'resources.example.test', owner: '内部运营',
        registeredAt: '2026-09-01', expiresAt: '2027-09-01',
        servers: { connect: { id: server } }, updatedAt,
      } });
    }
    if (!(await domains.exists({ filter: { id: domain } }))) return;
    if (!(await deployments.exists({ filter: (f) => f.or([
      f.string('id').eq(deployment), f.and([f.string('domainId').eq(domain), f.string('subdomain').eq('status')]),
    ]) }))) {
      await deployments.createOne({ values: {
        id: deployment, domainId: domain, serverId: server, subdomain: 'status',
        description: '公开状态页，使用站点路径，不包含实际探测。', updatedAt,
      } });
    }
    if (
      await deployments.exists({ filter: { id: deployment } }) &&
      !(await dockers.exists({ filter: (f) => f.or([
        f.string('id').eq(docker), f.and([f.string('serverId').eq(server), f.string('name').eq('status-web')]),
      ]) }))
    ) {
      await dockers.createOne({ values: {
        id: docker, serverId: server, name: 'status-web', image: 'nginx:1.28-alpine', ports: '8080:80',
        deployments: { connect: { id: deployment } }, notes: '此记录只保存人工维护的信息。', updatedAt,
      } });
    }
    if (!(await maintenanceRecords.exists({ filter: { id: maintenance } }))) {
      await maintenanceRecords.createOne({ values: {
        id: maintenance, serverId: server, performedAt: '2026-11-14',
        summary: '核对系统补丁和备份', notes: '已在线下检查备份任务日志。',
      } });
    }
  },
});
