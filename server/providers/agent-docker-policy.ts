import type { DockerWindow } from '../routes/agent-docker-schemas.js';

function formatter(timeZone: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

export function validDockerWindow(window: DockerWindow): boolean {
  if (window.start === window.end) return false;
  try { formatter(window.timeZone); return true; } catch { return false; }
}

// 先用真实时区换算墙上时间，再找实际经过的下一分钟；不假设每天固定 24 小时。
export function dockerAutoDeadline(window: DockerWindow | null, now: Date): Date | null {
  if (!window || !validDockerWindow(window)) return null;
  const clock = formatter(window.timeZone);
  const contains = (instant: Date) => {
    const minute = clock.format(instant);
    return window.start < window.end ? minute >= window.start && minute < window.end : minute >= window.start || minute < window.end;
  };
  if (!contains(now)) return null;
  const limit = now.getTime() + 10 * 60_000;
  for (let minute = (Math.floor(now.getTime() / 60_000) + 1) * 60_000; minute < limit; minute += 60_000) {
    const instant = new Date(minute);
    if (!contains(instant)) return instant;
  }
  return new Date(limit);
}
