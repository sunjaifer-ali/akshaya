import { choiceKey } from "@/lib/auth/login-guard";
import { clientIp, FAILURE_UPSERT } from "@/lib/auth/login-limit";
import { withTransaction } from "@/lib/db";

export async function assertLoginAllowed(choice: string, headers: Headers) {
  const ip = clientIp(headers);
  await withTransaction(async (sql) => {
    await sql.query(`create table if not exists login_limit (
      choice text not null,
      ip text not null,
      failures integer not null default 0,
      window_start timestamptz not null default now(),
      cooldown_until timestamptz,
      primary key (choice, ip)
    )`);
    await sql`delete from login_limit where window_start < now() - interval '1 day' and (cooldown_until is null or cooldown_until < now())`;
    const rows = await sql<{ cooldown: string | null }>`
      select cooldown_until::text as cooldown from login_limit where choice = ${choice} and ip = ${ip} for update
    `;
    const until = rows[0]?.cooldown ? Date.parse(rows[0].cooldown) : 0;
    if (until > Date.now()) throw new Error("Username or password is wrong.");
  });
}

export async function noteLoginFailure(choice: string, headers: Headers) {
  const ip = clientIp(headers);
  await withTransaction(async (sql) => {
    await sql.query(FAILURE_UPSERT, [choice, ip]);
  });
}

export async function clearLoginFailures(choice: string, headers: Headers) {
  const ip = clientIp(headers);
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  await sql`delete from login_limit where choice = ${choice} and ip = ${ip}`;
}

export function limitKey(userId: string): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim() || "centre-login-choice";
  return choiceKey(userId, secret);
}
