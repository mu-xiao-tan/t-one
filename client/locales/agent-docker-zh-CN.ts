import type { LocaleResource } from '@nocobase/i18n';
import type enUS from './agent-docker-en-US.js';

const zhCN: LocaleResource<typeof enUS> = {
  title: '容器运行',
  description: '查看所选服务器的容器及镜像更新检测结果。只有主机明确授权的 Compose 服务才能换版。',
  permission: { title: '更新', description: '为授权范围内的服务器设置自动更新窗口，或确认已检测到的镜像更新。', scope: '可更新 Docker 的服务器' },
  inventory: '容器清单', refresh: '刷新', noServers: '暂无可查看的已绑定服务器。',
  observedAt: '最近上报：', stale: '设备报告已过期。请等 Agent 重新上报，刷新后再确认更新。',
  truncated: '每次最多上报 16 个容器，优先显示主机已配置的服务；可能还有其他容器。',
  empty: 'Agent 未发现可显示的容器。', image: '镜像引用', currentImage: '当前镜像摘要或 ID', remoteDigest: '镜像仓库摘要',
  availability: { notReported: '尚无 Docker 报告', available: 'Docker 可用', disabled: '主机未启用 Docker 观察', unsupported: '当前操作系统不支持', unavailable: '本机 Docker 助手或引擎不可用' },
  status: { created: '已创建', running: '运行中', paused: '已暂停', restarting: '重启中', removing: '移除中', exited: '已退出', dead: '异常停止', unknown: '状态未知' },
  health: { none: '未设健康检查', starting: '等待健康检查', healthy: '健康', unhealthy: '不健康', unknown: '健康状态未知' },
  eligibility: {
    eligible: '检测到不同镜像；检测过程未拉取镜像。', unmanaged: '仅观察；主机未允许更新此容器。',
    notRunning: '仅可更新正在运行的服务。', noHealthcheck: '更新需要启用 Docker 健康检查。', unhealthy: '仅可更新健康的服务。',
    unsupportedService: '本机服务或回退镜像不满足受管更新条件。', digestUnavailable: '未能从仓库取得当前平台可验证的镜像。', upToDate: '运行中的镜像与镜像仓库一致。',
  },
  policy: {
    action: '更新窗口', title: '{{name}} 的自动更新', description: '默认关闭。开启后，Agent 只能在每天的设定窗口内启动切换，不含结束时刻；支持跨午夜。健康检查或回退可以在窗口结束后完成。',
    enable: '开启自动更新', start: '开始时间', end: '结束时间', timeZone: 'IANA 时区（例如 Asia/Shanghai）',
    disabled: '自动更新已关闭', scheduled: '自动更新：{{start}}–{{end}} · {{timeZone}}',
  },
  candidateImage: '候选镜像引用',
  imageCheck: {
    notReported: '尚未上报镜像检测', pending: '等待镜像检测', current: '已是最新', different: '检测到更新', failed: '镜像检测失败',
    uncomparable: '无法比对镜像', untracked: '未跟踪仓库标签', last: '最近检查：',
  },
  confirm: { action: '更新', title: '更新 {{name}}？', description: '请确认下列确切镜像摘要。若本机重新验证后仍一致，Agent 将仅重建此服务并检查健康状态；若验证失败，将尝试恢复旧镜像。服务可能短暂中断。', submit: '确认更新' },
  batch: { action: '更新全部候选', title: '更新当前服务器的全部候选？', description: '下列镜像将加入队列，Agent 逐项更新。服务可能短暂中断；入队不代表更新完成，请在 Docker 更新记录查看结果。', queued: '已提交 {{count}} 项更新任务，请在 Docker 更新记录查看结果。' },
  trend: {
    title: '项目监控', project: 'Docker 项目', compose: 'Compose · {{name}}', container: '容器 · {{name}}',
    chart: '容器状态趋势', running: '运行中', stopped: '未运行', unhealthy: '不健康',
    noProjects: '暂无已上报的 Docker 项目。', empty: '这个时段没有可用的项目样本。',
    hint: '按采样统计容器数量。不健康可与运行中重叠；离线、缺测和不完整的上报不补零。',
  },
  history: { title: 'Docker 更新记录', empty: '暂无 Docker 更新任务。', details: '状态变更记录' },
  mode: { manual: '人工确认', auto: '自动', },
  job: { waiting: '等待 Agent 领取', updating: 'Agent 已领取', succeeded: '新镜像运行健康', rolledBack: '已恢复旧镜像', failed: '失败', expired: '未切换，任务已过期', unconfirmed: '尚未确认结果' },
  reason: {
    preconditionChanged: '本机允许名单、配置、运行容器或仓库候选镜像已不匹配。',
    pullFailed: '无法拉取或验证镜像，未确认切换。', recreateFailed: '未确认服务切换到新镜像；原容器仍健康。',
    healthFailed: '新镜像未通过验证，已确认旧镜像恢复健康。', rollbackFailed: 'Agent 未能确认服务已恢复；请先在主机上检查再决定是否重试。',
    expired: '切换前目标已变更或允许启动的时段已结束。',
  },
  retry: '重试原请求',
  errors: { changed: '容器、候选镜像或更新条件已改变，请刷新后重新确认。', window: '请输入有效的 IANA 时区，且开始时间不能和结束时间相同。', queue: '设备待处理的 Docker 更新任务已达上限。' },
  workflow: { title: 'Docker 镜像更新', transition: { claim: 'Agent 领取更新', succeeded: '新镜像运行健康', rolledBack: '旧镜像恢复健康', failed: '回报失败', expire: '切换前过期' } },
};

export default zhCN;
