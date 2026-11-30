import { z } from 'zod';
import { reminderKindSchema } from './inventory-reminders-policy.js';

const emailItemSchema = z.object({
  kind: reminderKindSchema,
  label: z.string(),
  expiresAt: z.iso.date(),
  offsetDays: z.int(),
});
export type ReminderEmailItem = z.infer<typeof emailItemSchema>;

const emailDataSchema = z.object({
  date: z.iso.date(),
  digestUrl: z.string(),
  items: z.array(emailItemSchema).nonempty(),
});

function timingLabel(offset: number, chinese: boolean): string {
  if (offset === 0) return chinese ? '到期当天' : 'On the expiry date';
  const days = Math.abs(offset);
  if (chinese) return `到期${offset < 0 ? '前' : '后'} ${days} 天`;
  return `${days} ${days === 1 ? 'day' : 'days'} ${offset < 0 ? 'before' : 'after'} expiry`;
}

export function renderReminderEmail(
  locale: string,
  data: Readonly<Record<string, unknown>>,
) {
  const { date, digestUrl, items } = emailDataSchema.parse(data);
  const chinese = locale === 'zh-CN';
  const formatDate = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  });
  const format = (day: string) => formatDate.format(new Date(day));
  const groups = { servers: [] as string[], domains: [] as string[] };
  items.sort(
    (a, b) =>
      a.expiresAt.localeCompare(b.expiresAt) ||
      a.label.localeCompare(b.label, locale),
  );
  for (const item of items) {
    const group = groups[item.kind];
    // 资源名称保持在同一行，不能伪装成邮件里另一项或一段说明。
    const label = item.label.replace(/[\r\n\u0085\u2028\u2029]+/gu, ' ');
    group.push(
      chinese
        ? `${group.length + 1}. ${label}｜到期日期：${format(item.expiresAt)}｜${timingLabel(item.offsetDays, true)}`
        : `${group.length + 1}. ${label} | Expires: ${format(item.expiresAt)} | ${timingLabel(item.offsetDays, false)}`,
    );
  }
  const count = items.length;
  const title = chinese
    ? `到期提醒：${count} 项资源`
    : `Expiry reminder: ${count} ${count === 1 ? 'resource' : 'resources'}`;
  const sections = [
    chinese ? `提醒日期：${format(date)}` : `Reminder date: ${format(date)}`,
  ];
  if (groups.servers.length)
    sections.push(
      [
        chinese
          ? `服务器（${groups.servers.length} 项）`
          : `Servers (${groups.servers.length})`,
        ...groups.servers,
      ].join('\n'),
    );
  if (groups.domains.length)
    sections.push(
      [
        chinese
          ? `主域名（${groups.domains.length} 项）`
          : `Primary domains (${groups.domains.length})`,
        ...groups.domains,
      ].join('\n'),
    );
  sections.push(
    `${chinese ? '登录天王看板查看最新状态：' : 'Sign in to T-One to check the latest status:'}\n${digestUrl}`,
  );
  return { title, body: sections.join('\n\n') };
}
