import fileUi from '../extensions/nocobase-file-component-ui/locales/zh-CN.js';
import { inventoryZhCN } from '../pages/inventory/locale.js';
import hostAgentsZhCN from './host-agents-zh-CN.js';
import agentChecksZhCN from './agent-checks-zh-CN.js';
import agentTelemetryZhCN from './agent-telemetry-zh-CN.js';
import reminderZhCN from '../pages/settings/inventory-reminders/zh-CN.js';
import type { AppResource } from './en-US.js';
import systemZhCN from './system/zh-CN.js';

const zhCN: AppResource = {
  // The template's own copy; see `./en-US.ts`.
  ...systemZhCN,
  ...fileUi,
  'navigation.brandHome': '天王看板首页',
  'navigation.softwareVersion': 'v{{version}}',
  'auth.brandTitle': '服务器资源总览与日常维护',
  'auth.brandDescription':
    '集中查看服务器、部署和关联域名，登记续费与日常维护。',
  app: { ...systemZhCN.app, title: '天王看板' },
  dataTable: {
    ...systemZhCN.dataTable,
    recordCount: '共 {{count}} 条记录',
    moveColumnUp: '上移{{column}}',
    moveColumnDown: '下移{{column}}',
    clearSort: '取消排序',
    resetColumns: '恢复默认列',
  },
  datePicker: { ...systemZhCN.datePicker, backToToday: '回到今天' },
  settings: {
    ...systemZhCN.settings,
    title: '应用设置',
    platform: '平台设置',
  },
  sidebarFooter: {
    projectLink: '访问项目网站',
  },
  dataBackup: {
    title: '数据备份',
    description: '通过 JSON 文件导出或导入台账基础数据和到期提醒规则。',
    included:
      '包含五类台账及其关联、服务商标志、维护记录、每条资源的提醒开关，以及已保存的提醒规则、时区和渠道选择。',
    excluded:
      '不包含账号、角色、负责人、额外收件人、渠道凭据、投递历史或应用密钥。',
    fullBackup: '如需备份完整实例，请在服务器上的应用目录运行：',
    export: {
      title: '导出基础数据',
      description:
        '将当前台账和已保存的提醒规则下载为可在其他天王看板实例导入的 JSON 文件。',
      action: '一键导出',
      pending: '正在准备下载…',
      started: '已开始下载 JSON 文件。',
      limit: '台账数据超出基础数据导出上限，请改用完整实例备份。',
      failed: '无法下载备份，请检查网络后重试。',
    },
    import: {
      title: '导入基础数据',
      description:
        '不会覆盖现有记录或提醒规则。导入的提醒规则默认关闭；数据无效或冲突时，整批不写入。',
      file: '备份文件',
      hint: '请选择天王看板导出的 JSON 文件，大小不超过 {{maxMiB}} MiB。',
      action: '一键导入',
      pending: '正在导入…',
      success_one: '已导入 {{count}} 条记录。',
      success_other: '已导入 {{count}} 条记录。',
      empty: '此备份没有可导入的记录。',
      reminderImported:
        '已导入到期提醒规则，发送保持关闭。请核对负责人、收件人及渠道后再启用。',
      tooLarge: '文件超过 {{maxMiB}} MiB，请选择较小的天王看板导出文件。',
      limit: '此备份的数据量超出导入上限，请选择较小的天王看板导出文件。',
      invalid:
        '此文件不是受支持的天王看板备份，请使用未经修改的 JSON 导出文件。',
      invalidRecord:
        '备份中有无效的记录字段，请从版本兼容的天王看板实例重新导出。',
      unreadable: '无法读取文件。请确认文件已保存到本机，再重新选择。',
      references:
        '备份中的部分记录引用了缺失的记录。请重新导出完整台账后再导入。',
      conflict:
        '备份中的记录与现有数据冲突。请检查重复记录，或将备份导入空实例。',
      reminderConflict:
        '目标实例已保存到期提醒规则，无法覆盖；本次未导入任何数据。',
      remindersActive:
        '请先关闭目标实例的到期提醒发送，再导入含已开启提醒的资源。本次未导入任何数据。',
      restore: '上一次导入的结果尚未确认，请选择同一文件以安全确认结果。',
      uncertain: '无法确认导入结果。请使用同一文件重试，不会重复导入。',
      expired:
        '重试期限已结束，请先检查相关记录是否已导入，再决定是否重新导入。',
      failed: '无法导入备份，请检查网络后重试。',
    },
  },
  inventory: inventoryZhCN,
  hostAgents: hostAgentsZhCN,
  agentChecks: agentChecksZhCN,
  agentTelemetry: agentTelemetryZhCN,
  inventoryReminders: reminderZhCN,
  home: {
    title: '天王看板',
    tagline: '服务器资源，一处看清；日常维护，心中有数。',
    hideIntro: '隐藏看板介绍',
    showIntro: '显示看板介绍',
    monitoring: {
      title: '监控速览',
      hosts: '服务器',
      pickCheck: '检测项目',
      latestValue: '最新报告',
      latestCheck: '最近收到结果',
      openCheck: '查看检测详情',
      chartHint: '最近 24 小时。折线表示平均值，断线表示没有采样。',
      range: '最近 24 小时',
    },
    renewals: {
      title: '续费概览',
      records: '待处理续费',
      status: { expired: '已过期', today: '今日到期', upcoming: '未来 30 天到期' },
      empty: '当前没有需要续费的记录。',
      failed: '部分续费数据未能加载。',
    },
  },
  appearance: {
    ...systemZhCN.appearance,
    themes: {
      ...systemZhCN.appearance.themes,
      ledger: '账簿索引',
      blueprint: '蓝图节点',
      archive: '凿刻档案',
      steel: '钢蓝',
    },
  },
  profile: {
    title: '个人资料',
    description: '维护你在此应用中显示的名称和头像。',
    name: '显示名称',
    nameRequired: '请输入显示名称。',
    avatar: '头像',
    avatarHint: '请选择不超过 10 MB 的 JPEG、PNG 或 WebP 图片。',
    changeAvatar: '上传头像',
    removeAvatar: '移除头像',
    cropTitle: '裁剪头像',
    cropHint: '拖动图片或按方向键调整位置，可在下方缩放。',
    cropArea: '图片位置',
    zoom: '缩放',
    saveAvatar: '保存头像',
    avatarSaved: '头像已更新。',
    invalidImage: '请选择可读取且不超过 10 MB 的 JPEG、PNG 或 WebP 图片。',
    avatarFailed: '未能保存头像，请重试。',
    saved: '个人资料已保存。',
    failed: '未能保存个人资料，请重试。',
  },
  accountInvitations: {
    title: '用户邀请',
    description: '邀请用户加入本应用。对方加入后，在用户管理中分配角色。',
    email: '电子邮箱',
    submit: '邀请用户',
    existingUser: '此邮箱已有账号，未发送邀请。',
    emailSent: '邀请邮件已发送，也可私下分享邀请链接。',
    linkOnly: '未发送邮件，请私下分享此邀请链接。',
    unavailable: '未返回可分享的链接，请检查邀请或重试。',
    link: '邀请链接',
    copy: '复制链接',
    copied: '已复制邀请链接。',
    copyFailed: '未能复制链接，请选中后手动复制。',
    failed: '未能创建邀请，请检查邮箱后重试。',
  },
  serviceProviders: {
    title: '服务商',
    description: '在共享台账中查找和维护服务商资料。',
    new: '新增服务商',
    detail: '服务商详情',
    edit: '编辑服务商',
    search: '搜索服务商',
    empty: '暂无服务商。',
    emptyValue: '—',
    rowActions: '操作',
    rowActionsFor: '{{name}}的更多操作',
    fields: {
      name: '名称',
      website: '网站',
      notes: '备注',
      websiteHint: '请输入以 https:// 或 http:// 开头的公开网站地址。',
      notesHint: '请勿填写密码、API 密钥或其他凭据。',
    },
    errors: {
      nameRequired: '请输入服务商名称。',
      nameTooLong: '名称不能超过 120 个字符。',
      nameTaken: '已存在同名服务商。',
      websiteInvalid: '请输入不含凭据的有效 HTTP 或 HTTPS 地址。',
      websiteTooLong: '网站地址不能超过 500 个字符。',
      notesTooLong: '备注不能超过 2,000 个字符。',
      searchTooLong: '搜索内容不能超过 120 个字符。',
      permissionCheck: '无法检查服务商权限。',
      forbidden: '你没有执行此操作的权限。',
      notFound: '该服务商已不存在，或不在你的访问范围内。',
      loadFailed: '无法加载服务商资料，请重试。',
      uncertain: '保存可能已成功。请使用原有内容重试，确认保存结果。',
      restoreInput:
        '上次保存未得到确认。请重新输入原有内容并保存，以确认结果。',
      originalInputRequired: '请准确输入上次提交的内容后重试。',
      operationExpired:
        '上次保存已无法重试。请在服务商名录中确认是否保存成功。',
    },
    saved: '已保存{{name}}。',
    actions: {
      view: {
        title: '查看',
        description: '搜索并查看所选记录范围内的服务商资料。',
      },
      create: {
        title: '创建',
        description: '向共享名录新增服务商。',
      },
      edit: {
        title: '编辑',
        description: '修改所选记录范围内服务商的名称、网站和备注。',
      },
    },
    roles: {
      reader: '服务商查看员',
      maintainer: '服务商维护员',
    },
  },
};

export default zhCN;
