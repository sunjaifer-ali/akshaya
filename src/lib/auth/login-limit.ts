export const WINDOW_MS = 15 * 60 * 1000;
export const MAX_COOLDOWN_MS = 15 * 60 * 1000;

export function cooldownFor(failures: number): number {
  if (failures < 5) return 0;
  if (failures < 8) return 30 * 1000;
  if (failures < 12) return 2 * 60 * 1000;
  return MAX_COOLDOWN_MS;
}

export function nextLimit(failures: number, windowStart: number, now: number) {
  const expired = now - windowStart >= WINDOW_MS;
  const count = expired ? 1 : failures + 1;
  const start = expired ? now : windowStart;
  return { failures: count, windowStart: start, cooldownUntil: now + cooldownFor(count) };
}

export const FAILURE_UPSERT = `
insert into login_limit (choice, ip, failures, window_start, cooldown_until)
values ($1, $2, 1, now(), now())
on conflict (choice, ip) do update
set failures = case when login_limit.window_start < now() - interval '15 minutes' then 1 else login_limit.failures + 1 end,
    window_start = case when login_limit.window_start < now() - interval '15 minutes' then now() else login_limit.window_start end,
    cooldown_until = now() + case
      when (case when login_limit.window_start < now() - interval '15 minutes' then 1 else login_limit.failures + 1 end) < 5 then interval '0 seconds'
      when (case when login_limit.window_start < now() - interval '15 minutes' then 1 else login_limit.failures + 1 end) < 8 then interval '30 seconds'
      when (case when login_limit.window_start < now() - interval '15 minutes' then 1 else login_limit.failures + 1 end) < 12 then interval '2 minutes'
      else interval '15 minutes'
    end
`;


export function clientIp(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim() ?? "";
  if (/^[\d.:a-fA-F]+$/.test(real)) return real.slice(0, 64);
  return "unknown";
}
