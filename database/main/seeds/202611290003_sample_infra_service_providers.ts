import { defineSeed } from '@nocobase/db';

// 使用保留域名，示例只展示台账信息，不依赖真实账号或外部连接。
const samples = [
  {
    id: '394d9d8a-aafd-4606-9d92-24b52dceb58f',
    name: '远帆云计算',
    website: 'https://cloud.example.com',
    notes: '用于部署内部应用的云主机和对象存储，账单按月核对。',
  },
  {
    id: 'a9001137-f308-4ba0-84fe-761320f9e2d8',
    name: '栖石域名服务',
    website: 'https://domains.example.com',
    notes: null,
  },
  {
    id: '0033a4b2-cac1-46f8-8472-721bfd5a9b12',
    name: '北辰机房托管',
    website: null,
    notes: '本地机柜托管及带宽服务，续费前与服务商核对机柜和线路清单。',
  },
];

export default defineSeed({
  name: '202611290003_sample_infra_service_providers',
  sample: true,
  async run(context) {
    const providers = context.repository('infraServiceProviders');
    const updatedAt = new Date();
    for (const row of samples) {
      const exists = await providers.exists({
        filter: (f) =>
          f.or([f.string('id').eq(row.id), f.string('name').eq(row.name)]),
      });
      if (!exists) await providers.createOne({ values: { ...row, updatedAt } });
    }
  },
});
