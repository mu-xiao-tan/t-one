export const inventoryKinds = [
  'providers',
  'servers',
  'domains',
  'deployments',
  'dockers',
] as const;

export type InventoryKind = (typeof inventoryKinds)[number];

export function supportsInventoryBatch(kind: InventoryKind): boolean {
  return kind !== 'providers';
}

export interface InventoryField {
  readonly key: string;
  readonly label: readonly [string, string];
  readonly type: 'text' | 'multiline' | 'url' | 'boolean' | 'date' | 'integer' | 'number' | 'ips' | 'relation';
  readonly required?: boolean;
  readonly target?: InventoryKind | 'users';
  readonly multiple?: boolean;
  readonly agentManaged?: boolean;
}

interface InventoryDefinition {
  readonly collection: string;
  readonly title: readonly [string, string];
  readonly titleField: string;
  readonly fields: readonly InventoryField[];
}

function column(key: string, en: string, zh: string, type: InventoryField['type'] = 'text', required?: boolean): InventoryField {
  return { key, label: [en, zh], type, required };
}

function relation(key: string, en: string, zh: string, target: NonNullable<InventoryField['target']>, options?: Pick<InventoryField, 'multiple' | 'required'>): InventoryField {
  return { key, label: [en, zh], type: 'relation', target, ...options };
}

const enabled = column('enabled', 'Enabled', '启用', 'boolean');
const notes = column('notes', 'Notes', '备注', 'multiline');
const expiration = [
  column('expiresAt', 'Expiry date', '到期日期', 'date'),
  column('price', 'Price', '价格', 'number'),
  relation('assignee', 'Assignee', '负责人', 'users'),
  enabled,
  column('remind', 'Expiry reminders', '到期提醒', 'boolean'),
  notes,
];

export const inventory: Readonly<Record<InventoryKind, InventoryDefinition>> = {
  providers: {
    collection: 'infraServiceProviders', title: ['Service providers', '服务商'], titleField: 'name',
    fields: [
      column('name', 'Name', '名称', 'text', true),
      column('logoUrl', 'Logo URL', '标志图片地址', 'url'),
      column('website', 'Website', '官网', 'url'),
      column('consoleUrl', 'Console URL', '控制台地址', 'url'),
      enabled,
      notes,
    ],
  },
  servers: {
    collection: 'infraServers', title: ['Servers', '服务器'], titleField: 'name',
    fields: [
      column('name', 'Name', '名称', 'text', true),
      relation('provider', 'Service provider', '服务商', 'providers'),
      column('account', 'Provider account reference', '服务商账号标识'),
      column('instanceId', 'Instance ID', '实例 ID'),
      column('region', 'Region', '地区'),
      column('publicIps', 'Public IP addresses', '公网 IP', 'ips'),
      column('privateIps', 'Private IP addresses', '内网 IP', 'ips'),
      column('cpu', 'CPU cores', 'CPU 核心数', 'integer'),
      column('memory', 'Memory (GB)', '内存 (GB)', 'number'),
      column('disk', 'Disk (GB)', '磁盘 (GB)', 'number'),
      column('bandwidth', 'Bandwidth (Mbps)', '带宽 (Mbps)', 'number'),
      column('os', 'Operating system', '操作系统'),
      column('agentInventorySync', 'Update inventory from Agent', '允许 Agent 更新资料', 'boolean'),
      { ...column('agentNotes', 'Agent information', 'Agent 信息备注', 'multiline'), agentManaged: true },
      column('managementUrl', 'Management URL', '管理地址', 'url'),
      column('openedAt', 'Start date', '开通日期', 'date'),
      ...expiration,
      relation('domains', 'Related domains', '关联主域名', 'domains', { multiple: true }),
    ],
  },
  domains: {
    collection: 'infraDomains', title: ['Domain names', '主域名'], titleField: 'domain',
    fields: [
      column('domain', 'Domain name', '域名', 'text', true),
      relation('registrar', 'Registrar', '注册商', 'providers'),
      relation('dnsProvider', 'DNS provider', 'DNS 服务商', 'providers'),
      column('registeredAt', 'Registration date', '注册日期', 'date'),
      column('owner', 'Registrant', '注册所有人'),
      ...expiration,
      relation('servers', 'Related servers', '关联服务器', 'servers', { multiple: true }),
    ],
  },
  deployments: {
    collection: 'infraDeployments', title: ['Domain deployments', '域名部署'], titleField: 'subdomain',
    fields: [
      column('subdomain', 'Subdomain prefix', '子域名前缀', 'text', true),
      relation('domain', 'Domain name', '主域名', 'domains', { required: true }),
      relation('server', 'Server', '服务器', 'servers', { required: true }),
      column('description', 'Service description', '服务说明', 'multiline'),
    ],
  },
  dockers: {
    collection: 'infraDockers', title: ['Docker inventory', 'Docker 台账'], titleField: 'name',
    fields: [
      column('name', 'Name', '名称', 'text', true),
      column('image', 'Image', '镜像', 'text', true),
      relation('server', 'Server', '服务器', 'servers', { required: true }),
      column('ports', 'Port mappings', '端口映射', 'multiline'),
      relation('deployments', 'Bound deployments', '绑定域名部署', 'deployments', { multiple: true }),
      column('compose', 'Docker Compose', 'Docker Compose', 'multiline'),
      column('command', 'Docker command', 'Docker 命令', 'multiline'),
      notes,
    ],
  },
};
