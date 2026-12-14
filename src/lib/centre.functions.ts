import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { CashClose, CentrePayout, CollectionDay, LedgerData } from "@/lib/ledger/types";
import { PAYOUT_KINDS, withCategories } from "@/lib/ledger/types";
import { addDays, isSunday } from "@/lib/ledger/dates";
import { assertRestoreLists, refuseOversized } from "@/lib/restore-limit";
import { canRevealPassword, passwordCopyIsPersistent, publicChoices, resolveLogin, type PublicChoice } from "@/lib/auth/login-guard";
import { countStarted, emptyNotes, matchCredits, creditRelation, normCreditName, normMobile, type CreditOpen, type CreditPay } from "@/lib/ledger/cash";
import { creditOwing, countsInCentreClose, creditGivenAfterPersonal, personalCreditAdjustments } from "@/lib/ledger/credit-link";
import { centreEmail, cleanUsername } from "@/lib/username";
import { withTransaction } from "@/lib/db";

export type CentreRole = "admin" | "employee" | "closer";

export type SharedBook = {
  book: LedgerData;
  touches: Record<string, string>;
};

const STAFF_LOGINS = [
  { name: "Ajitha", username: "ajitha" },
  { name: "Haseena", username: "haseena" },
  { name: "Sheena", username: "sheena" },
  { name: "Sajini", username: "sajini" },
  { name: "Rubeena", username: "rubeena" },
] as const;

function temporaryPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return `Ak${[...bytes].map((byte) => alphabet[byte % alphabet.length]).join("")}`;
}

async function openStaffLogin(name: string, username: string, password: string) {
  const { auth } = await import("@/lib/auth/server");
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  await sql`select pg_advisory_lock(hashtext(${`login:${username}`}))`;
  try {
    const taken = await sql<{ id: string }>`select id from "user" where username = ${username} or email = ${centreEmail(username)} limit 1`;
    if (taken[0]) {
      const member = await sql<{ user_id: string }>`select user_id from centre_member where user_id = ${taken[0].id} limit 1`;
      if (member[0]) throw new Error("That username is already used.");
      await sql`delete from "session" where "userId" = ${taken[0].id}`;
      await sql`delete from "account" where "userId" = ${taken[0].id}`;
      await sql`delete from "user" where id = ${taken[0].id}`;
    }
    const ctx = await auth.$context;
    const hash = await ctx.password.hash(password);
    const created = await ctx.internalAdapter.createUser({
      email: centreEmail(username),
      name,
      emailVerified: true,
    });
    if (!created?.id) throw new Error("Could not create that sign-in.");
    const again = await sql<{ id: string }>`select id from "user" where (username = ${username} or email = ${centreEmail(username)}) and id <> ${created.id} limit 1`;
    if (again[0]) {
      await sql`delete from "user" where id = ${created.id}`;
      throw new Error("That username is already used.");
    }
    await ctx.internalAdapter.linkAccount({
      userId: created.id,
      providerId: "credential",
      accountId: created.id,
      password: hash,
    });
    await sql`update "user" set username = ${username}, "displayUsername" = ${username} where id = ${created.id}`;
    await sql`delete from "session" where "userId" = ${created.id}`;
    const { savePasswordCopy } = await import("@/lib/password-copy.server");
    await savePasswordCopy(sql, created.id, password);
    return created.id as string;
  } finally {
    await sql`select pg_advisory_unlock(hashtext(${`login:${username}`}))`;
  }
}

async function ensureStaffLogins() {
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  await ensureUsernames(sql);
  for (const person of STAFF_LOGINS) {
    const existing = await sql<{ id: string }>`select id from "user" where username = ${person.username} or email = ${centreEmail(person.username)} limit 1`;
    let userId = existing[0]?.id;
    if (!userId) {
      try {
        userId = await openStaffLogin(person.name, person.username, temporaryPassword());
      } catch {
        const again = await sql<{ id: string }>`select id from "user" where username = ${person.username} or email = ${centreEmail(person.username)} limit 1`;
        userId = again[0]?.id;
      }
    }
    if (!userId) continue;
    const member = await sql<{ role: CentreRole }>`select role from centre_member where user_id = ${userId}`;
    if (member[0]?.role === "admin" || member[0]?.role === "closer") continue;
    await sql`insert into centre_member (user_id, role, name) values (${userId}, 'employee', ${person.name}) on conflict (user_id) do update set role = 'employee', name = ${person.name}`;
  }
}

export const centreHasAdmin = createServerFn({ method: "GET" }).handler(async () => {
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  await ensureUsernames(sql);
  const rows = await sql<{ count: number }>`select count(*)::int as count from centre_member where role = 'admin'`;
  return { hasAdmin: Number(rows[0]?.count ?? 0) > 0 };
});

export type LoginChoice = PublicChoice;

export const loginChoices = createServerFn({ method: "GET" }).handler(async () => {
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  await ensureUsernames(sql);
  const rows = await sql<{ userId: string; role: CentreRole; name: string }>`
    select m.user_id as "userId", m.role, m.name
    from centre_member m
    order by case m.role when 'admin' then 0 when 'closer' then 1 else 2 end, lower(m.name)
  `;
  const secret = process.env.BETTER_AUTH_SECRET?.trim() || "centre-login-choice";
  return publicChoices(rows.map((row) => ({ userId: row.userId, name: row.name, role: row.role })), secret);
});

export const signInChoice = createServerFn({ method: "POST" })
  .validator((input: { choice?: string; username?: string; password?: string }) => ({
    choice: String(input?.choice ?? "").trim(),
    username: String(input?.username ?? "").trim().toLowerCase(),
    password: String(input?.password ?? ""),
  }))
  .handler(async ({ data }) => {
    if (!data.password) throw new Error("Username or password is wrong.");
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const rows = await sql<{ userId: string; name: string; username: string | null; role: CentreRole }>`
      select m.user_id as "userId", m.name, u.username, m.role
      from centre_member m
      left join "user" u on u.id = m.user_id
    `;
    const secret = process.env.BETTER_AUTH_SECRET?.trim() || "centre-login-choice";
    const { getRequest } = await import("@tanstack/react-start/server");
    const { assertLoginAllowed, clearLoginFailures, limitKey, noteLoginFailure } = await import("@/lib/auth/login-limit.server");
    const { choiceKey } = await import("@/lib/auth/login-guard");
    const headers = getRequest()?.headers ?? new Headers();
    let account: ReturnType<typeof resolveLogin>;
    try {
      account = resolveLogin(
        rows.map((row) => ({ userId: row.userId, name: row.name, username: (row.username || "").toLowerCase(), role: row.role })),
        data,
        secret,
      );
    } catch {
      const probe = choiceKey(data.choice || data.username || "unknown", secret);
      try {
        await assertLoginAllowed(probe, headers);
        await noteLoginFailure(probe, headers);
      } catch {
        throw new Error("Username or password is wrong.");
      }
      throw new Error("Username or password is wrong.");
    }
    const key = limitKey(account.userId);
    try {
      await assertLoginAllowed(key, headers);
    } catch (error) {
      if (error instanceof Error && error.message === "Username or password is wrong.") throw error;
      throw new Error("Username or password is wrong.");
    }
    try {
      const { auth } = await import("@/lib/auth/server");
      const signed = await auth.api.signInUsername({ body: { username: account.username, password: data.password, rememberMe: false } });
      await clearLoginFailures(key, headers).catch(() => undefined);
      return { token: signed.token, role: account.role };
    } catch {
      try {
        await noteLoginFailure(key, headers);
      } catch {
        throw new Error("Username or password is wrong.");
      }
      throw new Error("Username or password is wrong.");
    }
  });

export const claimAdmin = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const existing = await sql<{ count: number }>`select count(*)::int as count from centre_member where role = 'admin'`;
    if (Number(existing[0]?.count ?? 0) > 0) {
      const mine = await sql<{ role: CentreRole }>`select role from centre_member where user_id = ${context.userId}`;
      return { role: mine[0]?.role ?? null };
    }
    const user = await sql<{ name: string }>`select name from "user" where id = ${context.userId}`;
    const claimed = await withTransaction(async (tx) => {
      await tx.query(`select pg_advisory_xact_lock(804271)`);
      const again = await tx<{ count: number }>`select count(*)::int as count from centre_member where role = 'admin'`;
      if (Number(again[0]?.count ?? 0) > 0) return false;
      await tx`insert into centre_member (user_id, role, name) values (${context.userId}, 'admin', ${user[0]?.name ?? "Admin"}) on conflict (user_id) do nothing`;
      return true;
    });
    if (!claimed) {
      const mine = await sql<{ role: CentreRole }>`select role from centre_member where user_id = ${context.userId}`;
      return { role: mine[0]?.role ?? null };
    }
    try {
      await ensureStaffLogins();
    } catch {
      // The first staff names can be added from Settings if this pass fails.
    }
    return { role: "admin" as const };
  });

export const myRole = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureUsernames(sql);
    const rows = await sql<{ role: CentreRole }>`select role from centre_member where user_id = ${context.userId}`;
    return { role: rows[0]?.role ?? null };
  });

export const listAccounts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    try {
      await ensureUsernames(sql);
    } catch {
      // A username repair must not hide the account list.
    }
    const rows = await sql<{ userId: string; role: CentreRole; name: string; username: string | null; email: string | null }>`
      select m.user_id as "userId", m.role, m.name, u.username, u.email as email
      from centre_member m
      left join "user" u on u.id = m.user_id
      order by case m.role when 'admin' then 0 when 'closer' then 1 else 2 end, m.name
    `;
    return rows.map((row) => ({
      userId: row.userId,
      role: row.role,
      name: row.name || "Account",
      username: (row.username || (row.email ?? "").split("@")[0] || row.name).trim().toLowerCase(),
    }));
  });

export const createEmployeeAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { name: string; username: string; password: string; role?: CentreRole }) => {
    const name = input.name.trim().slice(0, 80);
    const username = cleanUsername(input.username);
    const password = input.password;
    const role = input.role === "closer" ? "closer" : "employee";
    if (!name) throw new Error("Enter a name.");
    if (password.length < 8) throw new Error("Password needs at least 8 characters.");
    return { name, username, password, role };
  })
  .handler(async ({ context, data }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureMemberRoles(sql);
    const userId = await openStaffLogin(data.name, data.username, data.password);
    try {
      await sql`insert into centre_member (user_id, role, name) values (${userId}, ${data.role}, ${data.name}) on conflict (user_id) do update set role = ${data.role}, name = ${data.name}`;
    } catch (error) {
      await sql`delete from centre_member where user_id = ${userId}`;
      await sql`delete from "session" where "userId" = ${userId}`;
      await sql`delete from "account" where "userId" = ${userId}`;
      await sql`delete from "user" where id = ${userId}`;
      throw new Error(data.role === "closer" ? "The closing account was not saved. Try again." : "The staff account was not saved. Try again.");
    }
    return { ok: true, username: data.username, userId };
  });

export function staffLoginGaps(
  employees: { id: string; name: string; userId?: string; active: boolean }[],
  accounts: { userId: string; name: string; username: string; role: CentreRole }[],
) {
  const accountIds = new Set(accounts.map((account) => account.userId));
  const linked = new Set(employees.map((employee) => employee.userId).filter((id): id is string => Boolean(id)));
  const names = new Map<string, number>();
  for (const employee of employees) {
    const key = employee.name.trim().toLowerCase();
    names.set(key, (names.get(key) ?? 0) + 1);
  }
  return {
    staffWithoutLogin: employees.filter((employee) => !employee.userId || !accountIds.has(employee.userId)),
    counterWithoutStaff: accounts.filter((account) => account.role === "employee" && !linked.has(account.userId)),
    adminCloser: accounts.filter((account) => account.role === "admin" || account.role === "closer"),
    ambiguousNames: [...names.entries()].filter(([, count]) => count > 1).map(([name]) => name),
  };
}

export const changeAdminUsername = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((username: string) => cleanUsername(username))
  .handler(async ({ context, data: username }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureUsernames(sql);
    const taken = await sql<{ id: string }>`select id from "user" where (username = ${username} or email = ${centreEmail(username)}) and id <> ${context.userId} limit 1`;
    if (taken[0]) throw new Error("That username is already used.");
    await sql`update "user" set username = ${username}, "displayUsername" = ${username}, email = ${centreEmail(username)} where id = ${context.userId}`;
    return { ok: true, username };
  });

export const removeEmployeeAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((userId: string) => userId.trim())
  .handler(async ({ context, data: userId }) => {
    await requireAdmin(context.userId);
    if (userId === context.userId) throw new Error("You cannot remove your own admin account.");
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const rows = await sql<{ role: CentreRole }>`select role from centre_member where user_id = ${userId}`;
    if (rows[0]?.role === "admin") throw new Error("The admin account stays.");
    await sql`delete from centre_member where user_id = ${userId}`;
    await sql`delete from "session" where "userId" = ${userId}`;
    await sql`delete from "account" where "userId" = ${userId}`;
    await sql`delete from "user" where id = ${userId}`;
    const { forgetPasswordCopy } = await import("@/lib/password-copy.server");
    await forgetPasswordCopy(sql, userId);
    return { ok: true };
  });

export const resetEmployeePassword = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((userId: string) => userId.trim())
  .handler(async ({ context, data: userId }) => {
    await requireAdmin(context.userId);
    if (userId === context.userId) throw new Error("Change your own password from the form below.");
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const rows = await sql<{ role: CentreRole }>`select role from centre_member where user_id = ${userId}`;
    if (rows[0]?.role !== "employee" && rows[0]?.role !== "closer") throw new Error("Only a staff or closing password can be reset.");
    const { auth } = await import("@/lib/auth/server");
    const ctx = await auth.$context;
    const password = temporaryPassword();
    const hash = await ctx.password.hash(password);
    const updated = await sql`update "account" set password = ${hash} where "userId" = ${userId} and "providerId" = 'credential' returning id`;
    if (updated.length === 0) throw new Error("That account has no password to reset.");
    await sql`delete from "session" where "userId" = ${userId}`;
    const { savePasswordCopy } = await import("@/lib/password-copy.server");
    await savePasswordCopy(sql, userId, password);
    return { ok: true, password };
  });

export const rememberOwnPassword = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((password: string) => {
    const next = password.slice(0, 80);
    if (next.length < 8) throw new Error("Password needs at least 8 characters.");
    return next;
  })
  .handler(async ({ context, data: password }) => {
    await requireMember(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const { auth } = await import("@/lib/auth/server");
    const ctx = await auth.$context;
    const accounts = await sql<{ password: string | null }>`select password from "account" where "userId" = ${context.userId} and "providerId" = 'credential'`;
    const hash = accounts[0]?.password;
    if (!hash || !(await ctx.password.verify({ hash, password }))) throw new Error("Password was not saved.");
    const { savePasswordCopy } = await import("@/lib/password-copy.server");
    await savePasswordCopy(sql, context.userId, password);
    return { ok: true };
  });

export const revealStaffPassword = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((userId: string) => userId.trim())
  .handler(async ({ context, data: userId }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const rows = await sql<{ role: CentreRole }>`select role from centre_member where user_id = ${userId}`;
    if (!canRevealPassword(rows[0]?.role)) throw new Error("Only a staff or closing password can be shown.");
    const { readPasswordCopy } = await import("@/lib/password-copy.server");
    if (!passwordCopyIsPersistent()) throw new Error("Password copies are not kept. The app secret is missing.");
    const password = await readPasswordCopy(sql, userId);
    return { password };
  });

function optionalMobile(value: string): string {
  const mobile = value.replace(/\D/g, "").slice(0, 10);
  if (mobile.length > 0 && mobile.length !== 10) throw new Error("Enter a 10 digit mobile number, or leave it blank.");
  return mobile;
}

function departmentFee(personal: boolean, value: unknown): number {
  if (!personal) return 0;
  const amount = Math.round(Number(value) || 0);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1000000) throw new Error("Enter the department amount, or leave it empty.");
  return amount;
}

function paySplit(amount: number, mode: unknown, cashPart: unknown, personalGpay: boolean): { payMode: "cash" | "gpay" | "mixed"; cashPart: number } {
  if (personalGpay || mode === "gpay") return { payMode: "gpay", cashPart: 0 };
  if (mode === "mixed") {
    const cash = Math.round(Number(cashPart));
    if (!Number.isFinite(cash) || cash <= 0 || cash >= amount) throw new Error("For mixed, enter the cash. It must be less than the service charge.");
    return { payMode: "mixed", cashPart: cash };
  }
  return { payMode: "cash", cashPart: amount };
}

function shapeServiceLine(line: ServiceLine): ServiceLine {
  const amount = Number(line.amount);
  const payMode = line.payMode === "gpay" || line.payMode === "mixed" || line.payMode === "cash" || line.payMode === "credit" || line.payMode === "advance" ? line.payMode : "";
  const raw = line.cashPart as number | string | null | undefined;
  const cashPart = raw == null || raw === "" ? null : Number(raw);
  return {
    ...line,
    amount,
    personalGpay: Boolean(line.personalGpay),
    department: Number(line.department) || 0,
    bankDepartment: Number(line.bankDepartment) || 0,
    payMode,
    cashPart: Number.isFinite(cashPart as number) ? cashPart : null,
  };
}

export type OpenCredit = { id: string; customer: string; mobile: string; staff: string; balance: number; opened: number; date: string };

export const addCustomerMove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { kind: string; customer: string; mobile: string; amount: number; serviceCharge?: number; department?: number; creditDate?: string; creditId?: string; requestKey?: string; destination?: string }) => {
    const kind = input.kind === "debit" ? "debit" : input.kind === "credit" ? "credit" : "";
    const customer = input.customer.trim().slice(0, 80);
    const mobile = optionalMobile(input.mobile);
    const serviceCharge = Math.max(0, Math.round(Number(input.serviceCharge) || 0));
    const departmentPay = Math.max(0, Math.round(Number(input.department) || 0));
    const split = kind === "credit" && (serviceCharge > 0 || departmentPay > 0);
    const amount = split ? serviceCharge + departmentPay : Math.round(Number(input.amount));
    const creditDate = /^\d{4}-\d{2}-\d{2}$/.test(String(input.creditDate ?? "")) ? String(input.creditDate) : "";
    const creditId = String(input.creditId ?? "").trim().slice(0, 80);
    const requestKey = String(input.requestKey ?? "").trim().slice(0, 80);
    const destination = input.destination === "personal" ? "personal" : input.destination === "gpay" ? "gpay" : "cash";
    if (!kind) throw new Error("Choose credit or debit.");
    if (!customer) throw new Error("Enter the customer name.");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new Error("Enter the amount.");
    if (kind === "debit" && !creditId) throw new Error("Pick the credit.");
    return { kind, customer, mobile, amount, serviceCharge: split ? serviceCharge : 0, department: split ? departmentPay : 0, creditDate, creditId, requestKey, destination };
  })
  .handler(async ({ context, data }) => {
    const role = await requireMember(context.userId);
    if (role === "closer") throw new Error("This login is only for the closing.");
    const date = indiaToday();
    return withTransaction(async (sql) => {
      await ensureCustomerTable(sql);
      let due: OpenCredit | undefined;
      if (data.kind === "debit") {
        const repeat = data.requestKey
          ? await sql<{ id: string }>`select id from customer_move where request_key = ${data.requestKey} limit 1`
          : [];
        if (repeat.length > 0) return { ok: true as const };
        const locked = await sql<{ id: string; customer: string; mobile: string; amount: number; taken_on: string; kind: string }>`
          select id, customer, mobile, amount, taken_on::text as taken_on, kind from customer_move where id = ${data.creditId} for update
        `;
        const credit = locked[0];
        if (!credit || credit.kind !== "credit") throw new Error("Pick the credit.");
        const rows = await sql<{ id: string; customer: string; mobile: string; amount: number; taken_on: string; kind: string; source_date: string | null; credit_id: string | null }>`
          select id, customer, mobile, amount, taken_on::text as taken_on, kind, source_date, credit_id
          from customer_move
          where kind = 'credit' or kind = 'debit' or kind = 'writeoff'
        `;
        const credits = rows
          .filter((row) => row.kind === "credit")
          .map((row) => ({ id: row.id, customer: row.customer, mobile: row.mobile, date: String(row.taken_on).slice(0, 10), opened: Number(row.amount) || 0 }));
        const payments = rows
          .filter((row) => row.kind !== "credit")
          .map((row) => ({ creditId: row.credit_id || "", name: row.customer, mobile: row.mobile, amount: Number(row.amount) || 0, sourceDate: row.source_date ? String(row.source_date).slice(0, 10) : "" }));
        const owing = creditOwing(credits, payments, data.creditId);
        if (data.amount > owing) throw new Error("That customer does not owe this much. Pick the credit.");
        due = { id: credit.id, customer: credit.customer, mobile: credit.mobile, staff: "", balance: owing, opened: Number(credit.amount), date: String(credit.taken_on).slice(0, 10) };
      }
      const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
      const staff = (member[0]?.name || "Staff").trim().slice(0, 80);
      const id = crypto.randomUUID();
      const customer = due?.customer || data.customer;
      const mobile = due?.mobile || data.mobile;
      const sourceDate = data.kind === "debit" ? due?.date || data.creditDate : "";
      const creditId = data.kind === "debit" ? data.creditId : "";
      await sql`insert into customer_move (id, taken_on, user_id, staff_name, customer, mobile, kind, amount, source_date, credit_id, request_key, personal_gpay)
        values (${id}, ${date}, ${context.userId}, ${staff}, ${customer}, ${mobile}, ${data.kind}, ${data.amount}, ${sourceDate}, ${creditId || null}, ${data.requestKey || null}, ${data.kind === "debit" && data.destination === "personal"})`;
      if (data.kind === "credit" && data.serviceCharge > 0) {
        await ensureServiceTable(sql);
        await sql`insert into service_entry (id, taken_on, user_id, staff_name, service, customer, mobile, amount, personal_gpay, department, bank_department, pay_mode, cash_part, credit_move_id)
          values (${crypto.randomUUID()}, ${date}, ${context.userId}, ${staff}, ${"Credit"}, ${data.customer}, ${data.mobile}, ${data.serviceCharge}, ${false}, ${0}, ${0}, ${"credit"}, ${null}, ${id})`;
      }
      await rollCreditSave(sql, date, data.kind === "credit" && data.serviceCharge > 0);
      if (data.kind === "debit" && data.destination === "personal") await rollCounterDay(sql, date);
      return { ok: true };
    });
  });

export const writeOffCredit = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { customer: string; amount: number; mobile?: string }) => {
    const customer = input.customer.trim().slice(0, 80);
    const amount = Math.round(Number(input.amount));
    const mobile = optionalMobile(input.mobile ?? "");
    if (!customer) throw new Error("Enter the customer name.");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new Error("Enter the amount to write off.");
    return { customer, amount, mobile };
  })
  .handler(async ({ context, data }) => {
    await requireAdmin(context.userId);
    const date = indiaToday();
    await withTransaction(async (sql) => {
      await ensureCustomerTable(sql);
      const open = await openCredits(sql);
      const due = findOpenCredit(open, data.customer, data.mobile);
      if (!due || due.balance < data.amount) throw new Error("That customer does not owe this much.");
      const limit = addDays(date, -30);
      if (!due.date || due.date > limit) throw new Error("A credit can be written off only after 30 days.");
      const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
      const staff = (member[0]?.name || "Admin").trim().slice(0, 80);
      const id = crypto.randomUUID();
      await sql`insert into customer_move (id, taken_on, user_id, staff_name, customer, mobile, kind, amount, source_date)
        values (${id}, ${date}, ${context.userId}, ${staff}, ${due.customer}, ${due.mobile}, ${"writeoff"}, ${data.amount}, ${due.date})`;
      await addBadCredit(sql, id, date, due.customer, data.amount);
      await rollCreditDay(sql, date);
    });
    return { ok: true };
  });

export const assignRepayment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string; customer: string; mobile?: string; creditDate: string }) => {
    const id = input.id.trim();
    const customer = input.customer.trim().slice(0, 80);
    const mobile = optionalMobile(input.mobile ?? "");
    const creditDate = /^\d{4}-\d{2}-\d{2}$/.test(input.creditDate) ? input.creditDate : "";
    if (!id || !customer || !creditDate) throw new Error("Pick the credit.");
    return { id, customer, mobile, creditDate };
  })
  .handler(async ({ context, data }) => {
    await requireAdmin(context.userId);
    await withTransaction(async (sql) => {
      await ensureCustomerTable(sql);
      await ensureDiaryTable(sql);
      const rows = await sql<{ taken_on: string; customer: string; mobile: string; amount: number; kind: string; source_date: string | null }>`
        select taken_on::text as taken_on, customer, mobile, amount, kind, source_date from customer_move where id = ${data.id}
      `;
      const row = rows[0];
      if (!row || (row.kind !== "debit" && row.kind !== "writeoff")) throw new Error("That payment is not there.");
      const open = await openCredits(sql);
      const due = open.filter(
        (line) =>
          line.date === data.creditDate &&
          creditRelation(data.customer, data.mobile, line.customer, line.mobile) !== "different",
      );
      if (due.length !== 1) throw new Error("These credits cannot be told apart. The payment was not placed.");
      const chosen = due[0];
      const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
      const staff = (member[0]?.name || "Admin").trim().slice(0, 80);
      await sql`update customer_move set source_date = ${chosen.date} where id = ${data.id}`;
      await sql`insert into centre_diary (id, for_date, note, customer, mobile, user_id, staff_name)
        values (${crypto.randomUUID()}, ${String(row.taken_on).slice(0, 10)}, ${`Staff confirmed repayment of ${row.amount} on ${String(row.taken_on).slice(0, 10)} for ${row.customer} against the credit dated ${chosen.date}. Amount and date unchanged.`}, ${row.customer}, ${row.mobile}, ${context.userId}, ${staff})`;
      await rollCreditDay(sql, String(row.taken_on).slice(0, 10));
    });
    return { ok: true };
  });

export const customerCreditDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((month: string) => {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("Pick a month.");
    return month;
  })
  .handler(async ({ context, data: month }) => {
    const role = await requireMember(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureCustomerTable(sql);
    return creditDesk(sql, context.userId, role === "admin", indiaToday(), month);
  });

export const creditRegister = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureCustomerTable(sql);
    const stored = await sql<{ taken_on: string; staff: string; customer: string; mobile: string; kind: string; amount: number; personal_gpay: boolean | null }>`
      select taken_on::text as taken_on, staff_name as staff, customer, mobile, kind, amount, personal_gpay
      from customer_move order by taken_on, created_at
    `;
    const lines = stored.map((line) => ({
      date: dayText(line.taken_on),
      staff: line.staff,
      customer: line.customer,
      mobile: line.mobile,
      kind: line.kind === "debit" ? "Payment" : line.kind === "writeoff" ? "Write off" : "Credit",
      amount: Number(line.amount),
      destination: line.kind === "debit" && line.personal_gpay ? "Personal GPay (ACE)" : "",
    }));
    const bookRow = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
    const book = bookRow[0] ? asJson(bookRow[0].data) : null;
    const names = new Map((book?.employees ?? []).map((employee) => [employee.id, employee.name]));
    const creditDays = new Set(lines.filter((line) => line.kind === "Credit").map((line) => line.date));
    const paymentDays = new Set(lines.filter((line) => line.kind === "Payment").map((line) => line.date));
    for (const close of book?.cashCloses ?? []) {
      if (!creditDays.has(close.date)) {
        for (const item of close.creditGiven ?? []) {
          if (!item.amount || !item.customer?.trim()) continue;
          lines.push({
            date: close.date,
            staff: names.get(item.employeeId) ?? "",
            customer: item.customer.trim(),
            mobile: "",
            kind: "Credit",
            amount: item.amount,
            destination: "",
          });
        }
      }
      if (!paymentDays.has(close.date)) {
        for (const item of close.creditPaid ?? []) {
          if (!item.amount || !item.name?.trim()) continue;
          lines.push({
            date: close.date,
            staff: "",
            customer: item.name.trim(),
            mobile: "",
            kind: "Payment",
            amount: item.amount,
            destination: "",
          });
        }
      }
    }
    lines.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const open = await openCredits(sql);
    return { lines, open };
  });

export const closingCredit = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Pick a date.");
    return date;
  })
  .handler(async ({ context, data: date }) => {
    await requireClose(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureCustomerTable(sql);
    const position = await positionAsOf(sql, date);
    return { given: position.given, paid: position.paid, unpaid: position.unpaid };
  });

export const removeCustomerMove = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => id.trim())
  .handler(async ({ context, data: id }) => {
    await requireAdmin(context.userId);
    await withTransaction(async (sql) => {
      await ensureCustomerTable(sql);
      await ensureServiceTable(sql);
      const rows = await sql<{ taken_on: string; customer: string; kind: string; amount: number }>`
        select taken_on::text as taken_on, customer, kind, amount from customer_move where id = ${id}
      `;
      const linked = await sql<{ taken_on: string }>`select taken_on::text as taken_on from service_entry where credit_move_id = ${id}`;
      await sql`delete from service_entry where credit_move_id = ${id}`;
      await sql`delete from customer_move where id = ${id}`;
      const gone = rows[0];
      const date = gone?.taken_on?.slice(0, 10);
      if (date && gone) await stripClosedCredit(sql, date, gone.kind, gone.customer, Number(gone.amount) || 0);
      if (date) await rollCreditDay(sql, date);
      const dates = new Set<string>();
      if (date) dates.add(date);
      for (const row of linked) {
        const taken = row.taken_on?.slice(0, 10);
        if (taken) dates.add(taken);
      }
      for (const taken of dates) await rollCounterDay(sql, taken);
      await dropBadCredit(sql, id);
    });
    return { ok: true };
  });

async function stripClosedCredit(
  sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>,
  date: string,
  kind: string,
  customer: string,
  amount: number,
) {
  const current = await sql<{ data: LedgerData | string; touches: Record<string, string> | string }>`
    select data, touches from centre_book where id = 'centre' for update
  `;
  const row = readRow(current[0]);
  if (!row) return;
  const name = customer.trim().toLowerCase();
  let dropped = false;
  const cashCloses = (row.data.cashCloses ?? []).map((close) => {
    if (close.date !== date || dropped) return close;
    if (kind === "credit") {
      const creditGiven = (close.creditGiven ?? []).filter((item) => {
        if (dropped) return true;
        const same = (item.customer ?? "").trim().toLowerCase() === name && (item.amount || 0) === amount;
        if (!same) return true;
        dropped = true;
        return false;
      });
      return { ...close, creditGiven };
    }
    if (kind === "debit") {
      const creditPaid = (close.creditPaid ?? []).filter((item) => {
        if (dropped) return true;
        const same = (item.name ?? "").trim().toLowerCase() === name && (item.amount || 0) === amount;
        if (!same) return true;
        dropped = true;
        return false;
      });
      return { ...close, creditPaid };
    }
    return close;
  });
  if (!dropped) return;
  await writeBook(sql, { ...row.data, cashCloses }, row.touches);
}

function dayText(value: unknown): string {
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const text = String(value ?? "");
  const found = text.match(/\d{4}-\d{2}-\d{2}/);
  return found ? found[0] : text.slice(0, 10);
}

let customerTableReady = false;

async function ensureCustomerTable(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  if (customerTableReady) return;
  await sql.query(
    `create table if not exists customer_move (
      id text primary key,
      taken_on date not null,
      user_id text not null,
      staff_name text not null,
      customer text not null,
      mobile text not null,
      kind text not null,
      amount integer not null,
      created_at timestamptz not null default now()
    )`,
  );
  await sql.query(`create index if not exists customer_move_taken_on on customer_move (taken_on)`);
  await sql.query(`alter table customer_move add column if not exists source_date text`);
  await sql.query(`alter table customer_move add column if not exists credit_id text`);
  await sql.query(`alter table customer_move add column if not exists request_key text`);
  await sql.query(`alter table customer_move add column if not exists personal_gpay boolean not null default false`);
  await sql.query(`create unique index if not exists customer_move_request_key on customer_move (request_key) where request_key is not null`);
  customerTableReady = true;
}

type OpenRow = { id?: string; key: string; customer: string; mobile: string; staff: string; balance: number; opened: number; date: string };

function creditName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function addOpenCredit(
  lines: OpenRow[],
  item: { id?: string; customer: string; mobile: string; staff: string; amount: number; date: string },
  fromClose = false,
) {
  const amount = Math.round(item.amount);
  const name = creditName(item.customer);
  if (amount <= 0 || !name) return;
  if (item.id) {
    lines.push({
      id: item.id,
      key: item.id,
      customer: item.customer.trim(),
      mobile: item.mobile,
      staff: item.staff,
      balance: amount,
      opened: amount,
      date: item.date,
    });
    return;
  }
  if (lines.some((line) => line.date === item.date && line.opened === amount && creditName(line.customer) === name)) return;
  if (fromClose && lines.some((line) => line.opened === amount && creditName(line.customer) === name)) return;
  lines.push({
    key: `${name}|${item.date}|${lines.length}`,
    customer: item.customer.trim(),
    mobile: item.mobile,
    staff: item.staff,
    balance: amount,
    opened: amount,
    date: item.date,
  });
}

function payOpenCredit(lines: OpenRow[], name: string, amount: number, date: string, mobile = "", sourceDate = "") {
  const matched = matchCredits(
    lines.map((line) => ({ date: line.date, customer: line.customer, mobile: line.mobile, staff: line.staff, opened: line.opened, paid: line.opened - line.balance, balance: line.balance })),
    [{ name, mobile, amount, date, sourceDate }],
  );
  matched.lines.forEach((next, index) => {
    lines[index].balance = next.balance;
  });
}
function findOpenCredit(open: OpenCredit[], customer: string, mobile: string, creditDate = ""): OpenCredit | undefined {
  const related = open.filter((line) => creditRelation(customer, mobile, line.customer, line.mobile) === "same");
  const dated = creditDate ? related.filter((line) => line.date === creditDate) : related;
  if (dated.length === 1) return dated[0];
  return undefined;
}

function creditChoices(open: OpenCredit[], customer: string, mobile: string) {
  return open
    .filter((line) => creditRelation(customer, mobile, line.customer, line.mobile) !== "different")
    .map((line) => ({ date: line.date, customer: line.customer, mobile: line.mobile, staff: line.staff, balance: line.balance }));
}

function creditKey(name: string, mobile = ""): string {
  const base = name.trim().toLowerCase().replace(/\s+/g, " ");
  const digits = mobile.replace(/\D/g, "");
  return digits ? `${base}|${digits}` : base;
}

function foldCreditState(
  closes: CashClose[],
  moves: { id?: string; credit_id?: string | null; taken_on: string; customer: string; mobile: string; staff_name: string; kind: string; amount: number; source_date?: string | null }[],
  names: Map<string, string>,
  asOf = "",
  _trustMovesFrom = "",
): { lines: OpenRow[]; unallocated: { id: string; name: string; mobile: string; amount: number; date: string; sourceDate: string; reason: string; choices: { date: string; customer: string; mobile: string; balance: number }[] }[] } {
  const lines: OpenRow[] = [];
  const dated = moves
    .map((move) => ({ ...move, date: dayText(move.taken_on), sourceDate: dayText(move.source_date ?? "") }))
    .filter((move) => !asOf || move.date <= asOf);
  const used = closes.filter((close) => !asOf || close.date <= asOf);
  const byDate = new Map<string, typeof dated>();
  for (const move of dated) {
    const list = byDate.get(move.date) ?? [];
    list.push(move);
    byDate.set(move.date, list);
  }
  const dates = [...new Set([...used.map((close) => close.date), ...byDate.keys()])].filter((date) => !asOf || date <= asOf).sort();
  for (const date of dates) {
    const dayMoves = byDate.get(date) ?? [];
    const close = used.find((item) => item.date === date);
    for (const move of dayMoves.filter((item) => item.kind === "credit")) {
      addOpenCredit(lines, {
        id: move.id,
        customer: move.customer,
        mobile: move.mobile,
        staff: move.staff_name,
        amount: Number(move.amount) || 0,
        date,
      });
    }
    for (const item of close?.creditGiven ?? []) {
      addOpenCredit(
        lines,
        {
          customer: item.customer ?? "",
          mobile: "",
          staff: names.get(item.employeeId) ?? "",
          amount: item.amount,
          date,
        },
        true,
      );
    }
  }
  const payments: { id: string; creditId?: string; name: string; mobile: string; amount: number; date: string; sourceDate: string }[] = [];
  for (const date of dates) {
    const dayMoves = byDate.get(date) ?? [];
    const close = used.find((item) => item.date === date);
    const debits = dayMoves.filter((move) => move.kind === "debit");
    const fromMoves = debits.map((move) => ({
      id: move.id ?? "",
      creditId: move.credit_id ?? "",
      name: move.customer,
      mobile: move.mobile,
      amount: Number(move.amount) || 0,
      date,
      sourceDate: move.sourceDate,
    }));
    const fromClose = (close?.creditPaid ?? []).map((item) => ({ id: "", name: item.name ?? "", mobile: "", amount: item.amount || 0, date, sourceDate: "" }));
    const covered = fromMoves.map((item) => ({ name: creditKey(item.name), amount: item.amount, used: false }));
    const extras = fromClose.filter((item) => {
      const hit = covered.find((row) => !row.used && row.name === creditKey(item.name) && row.amount === item.amount);
      if (!hit) return true;
      hit.used = true;
      return false;
    });
    payments.push(...(fromMoves.length > 0 ? [...fromMoves, ...extras] : fromClose));
    for (const move of dayMoves.filter((item) => item.kind === "writeoff")) {
      payments.push({ id: move.id ?? "", name: move.customer, mobile: move.mobile, amount: Number(move.amount) || 0, date, sourceDate: move.sourceDate });
    }
  }
  const linked = payments.filter((item) => item.creditId);
  const loose = payments.filter((item) => !item.creditId);
  for (const payment of linked) {
    const line = lines.find((item) => item.id === payment.creditId && item.balance > 0);
    if (!line) continue;
    const take = Math.min(line.balance, payment.amount);
    line.balance -= take;
  }
  const matched = matchCredits(
    lines.map((line) => ({ date: line.date, customer: line.customer, mobile: line.mobile, staff: line.staff, opened: line.opened, paid: line.opened - line.balance, balance: line.balance })),
    loose,
  );
  matched.lines.forEach((next, index) => {
    lines[index].balance = next.balance;
  });
  return { lines, unallocated: matched.unallocated };
}

function foldCredits(
  closes: CashClose[],
  moves: { taken_on: string; customer: string; mobile: string; staff_name: string; kind: string; amount: number; source_date?: string | null }[],
  names: Map<string, string>,
  asOf = "",
  trustMovesFrom = "",
): OpenRow[] {
  return foldCreditState(closes, moves, names, asOf, trustMovesFrom).lines;
}

function earliestMove(dates: string[]): string {
  let first = "";
  for (const value of dates) {
    const date = dayText(value);
    if (!date) continue;
    if (!first || date < first) first = date;
  }
  return first;
}

async function creditState(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  const bookRow = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
  const book = bookRow[0] ? asJson(bookRow[0].data) : null;
  const names = new Map((book?.employees ?? []).map((employee) => [employee.id, employee.name]));
  const moves = await sql<{ id: string; credit_id: string | null; taken_on: string; customer: string; mobile: string; staff_name: string; kind: string; amount: number; source_date: string | null }>`
    select id, credit_id, taken_on::text as taken_on, customer, mobile, staff_name, kind, amount, source_date from customer_move order by created_at
  `;
  const state = foldCreditState(book?.cashCloses ?? [], moves, names, "", earliestMove(moves.map((move) => move.taken_on)));
  const unallocated = state.unallocated.filter((item) => item.id);
  return { unallocated };
}

async function openCredits(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>): Promise<OpenCredit[]> {
  const bookRow = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
  const book = bookRow[0] ? asJson(bookRow[0].data) : null;
  const names = new Map((book?.employees ?? []).map((employee) => [employee.id, employee.name]));
  const moves = await sql<{ id: string; credit_id: string | null; taken_on: string; customer: string; mobile: string; staff_name: string; kind: string; amount: number; source_date: string | null }>`
    select id, credit_id, taken_on::text as taken_on, customer, mobile, staff_name, kind, amount, source_date from customer_move order by created_at
  `;
  const trustMovesFrom = earliestMove(moves.map((move) => move.taken_on));
  return foldCredits(book?.cashCloses ?? [], moves, names, "", trustMovesFrom)
    .filter((line) => line.balance > 0)
    .map(({ id, customer, mobile, staff, balance, opened, date }) => ({ id: id || `${customer}|${date}|${opened}`, customer, mobile, staff, balance, opened, date }));
}

async function creditDesk(
  sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>,
  userId: string,
  admin: boolean,
  date: string,
  month = date.slice(0, 7),
) {
  const mine = await sql<{ kind: string; total: number }>`
    select kind, coalesce(sum(amount), 0)::int as total from customer_move
    where taken_on = ${date} and (${admin}::boolean or user_id = ${userId})
    group by kind
  `;
  const open = await openCredits(sql);
  const state = await creditState(sql);
  const credit = Number(mine.find((row) => row.kind === "credit")?.total ?? 0);
  const debit = Number(mine.find((row) => row.kind === "debit")?.total ?? 0);
  const unallocated = state.unallocated;
  if (!admin) {
    return {
      role: "employee" as const,
      credit,
      debit,
      open,
      unallocated,
      lines: [] as { id: string; date: string; staff: string; customer: string; mobile: string; kind: string; amount: number; destination: string }[],
    };
  }
  const lines = await sql<{ id: string; taken_on: string; staff: string; customer: string; mobile: string; kind: string; amount: number; personal_gpay: boolean | null }>`
    select id, taken_on::text as taken_on, staff_name as staff, customer, mobile, kind, amount, personal_gpay from customer_move
    where to_char(taken_on, 'YYYY-MM') = ${month}
    order by taken_on desc, created_at desc
  `;
  return {
    role: "admin" as const,
    credit,
    debit,
    open,
    unallocated,
    lines: lines.map((line) => ({
      id: line.id,
      date: String(line.taken_on).slice(0, 10),
      staff: line.staff,
      customer: line.customer,
      mobile: line.mobile,
      kind: line.kind,
      amount: Number(line.amount),
      destination: line.kind === "debit" && line.personal_gpay ? "Personal GPay (ACE)" : "",
    })),
  };
}

function shellClose(date: string): CashClose {
  return {
    date,
    notes: emptyNotes(),
    eDistrict: 0,
    csc: 0,
    credits: 0,
    bank: 0,
    fixed: 0,
    creditPaid: [],
    creditGiven: [],
    countedBy: "",
    accepted: false,
    creditSeparate: true,
    advanceHeld: 0,
    advanceServed: 0,
    advanceIn: 0,
    profitTaken: 0,
    profitNote: "",
    cashIn: 0,
    cashInNote: "",
  };
}

async function rollCreditDay(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, date: string) {
  await rollCreditSave(sql, date, false);
}

async function rollCreditSave(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, date: string, withCounter: boolean) {
  const current = await sql<{ data: LedgerData | string; touches: Record<string, string> | string }>`
    select data, touches from centre_book where id = 'centre' for update
  `;
  const row = readRow(current[0]);
  if (!row) return;
  let book = row.data;
  const touches = { ...row.touches };
  if (withCounter) {
    const synced = await resyncCounterSplits(sql, book, date);
    book = synced.book;
    touches[`day:${date}`] = new Date().toISOString();
  }
  const close = (book.cashCloses ?? []).find((item) => item.date === date);
  if (!close) {
    book = { ...book, cashCloses: [...(book.cashCloses ?? []), shellClose(date)] };
  }
  const position = await positionAsOf(sql, date, book);
  book = {
    ...book,
    cashCloses: (book.cashCloses ?? []).map((item) =>
      item.date === date ? { ...item, creditGiven: position.given, creditPaid: position.paid, credits: position.unpaid } : item,
    ),
  };
  touches[date] = new Date().toISOString();
  await writeBook(sql, book, touches);
}

async function positionAsOf(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, asOf: string, known?: LedgerData | null) {
  await ensureCustomerTable(sql);
  const book = known ?? (await (async () => {
    const bookRow = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
    return bookRow[0] ? asJson(bookRow[0].data) : null;
  })());
  const employees = book?.employees ?? [];
  const names = new Map(employees.map((employee) => [employee.id, employee.name]));
  const moves = await sql<{ id: string; credit_id: string | null; taken_on: string; customer: string; mobile: string; staff_name: string; kind: string; amount: number; source_date: string | null; personal_gpay: boolean | null }>`
    select id, credit_id, taken_on::text as taken_on, customer, mobile, staff_name, kind, amount, source_date, personal_gpay
    from customer_move where taken_on <= ${asOf} order by created_at
  `;
  const lines = foldCredits(book?.cashCloses ?? [], moves, names, asOf, earliestMove(moves.map((move) => move.taken_on)));
  const todayMoves = moves.filter((move) => dayText(move.taken_on) === asOf);
  const todayClose = (book?.cashCloses ?? []).find((item) => item.date === asOf);
  const given = todayMoves.some((move) => move.kind === "credit")
    ? creditGivenAfterPersonal(
        todayMoves
          .filter((move) => move.kind === "credit")
          .map((move) => ({
            employeeId: employees.find((person) => person.name.trim().toLowerCase() === move.staff_name.trim().toLowerCase())?.id ?? "",
            customer: move.customer,
            amount: Number(move.amount) || 0,
            creditId: move.id,
          })),
        todayMoves
          .filter((move) => move.kind === "debit" && move.personal_gpay)
          .map((move) => ({ amount: Number(move.amount) || 0, creditId: move.credit_id || "", personalGpay: true })),
      ).map(({ creditId: _creditId, ...line }) => line)
    : (todayClose?.creditGiven ?? []);
  const centreRepayments = todayMoves.filter((move) => countsInCentreClose(move.kind, Boolean(move.personal_gpay)));
  const paid = centreRepayments.length > 0 || todayMoves.some((move) => move.kind === "debit")
    ? centreRepayments.map((move) => ({ name: move.customer, amount: Number(move.amount) || 0 }))
    : (todayClose?.creditPaid ?? []);
  const unpaid = lines.reduce((sum, line) => sum + (line.balance > 0 ? line.balance : 0), 0);
  return { given, paid, unpaid };
}

export type OpenAdvance = {
  id: string;
  date: string;
  staff: string;
  customer: string;
  mobile: string;
  service: string;
  amount: number;
  mine: boolean;
};

export const advanceDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((month?: string) => {
    const value = typeof month === "string" ? month : "";
    if (value && !/^\d{4}-\d{2}$/.test(value)) throw new Error("Pick a month.");
    return value;
  })
  .handler(async ({ context, data: month }) => {
    const role = await requireMember(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureAdvanceTable(sql);
    const date = indiaToday();
    const open = await openAdvances(sql, context.userId);
    const paid = role === "admin" && month ? await paidAdvances(sql, month) : [];
    const refunded = await refundedAdvances(sql, month, date);
    const received = await sql<{ total: number }>`
      select coalesce(sum(amount), 0)::int as total from customer_advance where taken_on = ${date}
    `;
    return { role, held: open.reduce((sum, line) => sum + line.amount, 0), received: Number(received[0]?.total ?? 0), open, paid, refunded };
  });

export const closingAdvance = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Pick a date.");
    return date;
  })
  .handler(async ({ context, data: date }) => {
    await requireClose(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureAdvanceTable(sql);
    return readClosingAdvance(sql, date);
  });

async function readClosingAdvance(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, date: string) {
    const released = await releaseAdvanceCharges(sql);
    if (released.length > 0) {
      try {
        await stampAdvanceHeld(sql, released);
      } catch {
        // Live figures below are taken from the advance rows.
      }
    }
    const bookRow = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
    const book = bookRow[0] ? asJson(bookRow[0].data) : null;
    const last = [...(book?.cashCloses ?? [])].filter((item) => item.date < date).sort((a, b) => (a.date < b.date ? -1 : 1)).at(-1);
    const lastDate = last?.date ?? "";
    const since = lastDate || date;
    const rows = await sql<{ id: string; taken_on: string; used_on: string | null; refunded_on: string | null; staff_name: string; customer: string; mobile: string; service: string; amount: number }>`
      select id, taken_on::text as taken_on, used_on::text as used_on, refunded_on::text as refunded_on, staff_name, customer, mobile, service, amount
      from customer_advance
      where (used_on is null and refunded_on is null) or used_on > ${since} or refunded_on > ${since} or taken_on = ${date} or used_on = ${date} or refunded_on = ${date}
    `;
    const heldOf = (asOf: string) =>
      rows.reduce((sum, row) => {
        const taken = dayText(row.taken_on);
        const used = row.used_on ? dayText(row.used_on) : "";
        const refunded = row.refunded_on ? dayText(row.refunded_on) : "";
        if (taken > asOf || (used && used <= asOf) || (refunded && refunded <= asOf)) return sum;
        return sum + Number(row.amount);
      }, 0);
    const open = rows
      .filter((row) => {
        const taken = dayText(row.taken_on);
        const used = row.used_on ? dayText(row.used_on) : "";
        const refunded = row.refunded_on ? dayText(row.refunded_on) : "";
        return taken <= date && (!used || used > date) && (!refunded || refunded > date);
      })
      .map((row) => ({
        id: row.id,
        date: String(row.taken_on).slice(0, 10),
        staff: row.staff_name,
        customer: row.customer,
        mobile: row.mobile,
        service: row.service,
        amount: Number(row.amount),
      }));
    const paid = rows
      .filter((row) => row.used_on && dayText(row.used_on) === date)
      .map((row) => ({
        id: row.id,
        date: String(row.taken_on).slice(0, 10),
        staff: row.staff_name,
        customer: row.customer,
        mobile: row.mobile,
        service: row.service,
        amount: Number(row.amount),
      }));
    const received = rows.reduce((sum, row) => (dayText(row.taken_on) === date ? sum + Number(row.amount) : sum), 0);
    const used = rows.reduce((sum, row) => (row.used_on && dayText(row.used_on) === date ? sum + Number(row.amount) : sum), 0);
    const refunded = rows.reduce((sum, row) => (row.refunded_on && dayText(row.refunded_on) === date ? sum + Number(row.amount) : sum), 0);
    const taken = received;
    const served = used;
    return { held: heldOf(date), lastDate, lastHeld: last ? heldOf(last.date) : 0, received, used, served, taken, refunded, open, paid, tracked: rows.length > 0 };
}

function shiftDay(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

export const closingDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Pick a date.");
    return date;
  })
  .handler(async ({ context, data: date }) => {
    await requireClose(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureCustomerTable(sql);
    await ensureAdvanceTable(sql);
    await ensureServiceTable(sql);
    const position = await positionAsOf(sql, date);
    const advance = await readClosingAdvance(sql, date);
    const payouts = (await readPayouts(sql, context.userId)).map(({ mine: _mine, ...item }) => item);
    const from = shiftDay(date, -40);
    const counter = await sql<{ taken_on: string; amount: number; personal: number; department: number; bank: number }>`
      select taken_on::text as taken_on,
        coalesce(sum(amount), 0)::int as amount,
        coalesce(sum(case when personal_gpay then amount else 0 end), 0)::int as personal,
        coalesce(sum(case when personal_gpay then department else 0 end), 0)::int as department,
        coalesce(sum(bank_department), 0)::int as bank
      from service_entry
      where taken_on >= ${from} and taken_on <= ${date}
      group by taken_on
    `;
    const hold = await personalCreditHold(sql, from, date);
    const creditDays = await sql<{ taken_on: string; kind: string; amount: number }>`
      select taken_on::text as taken_on, kind, coalesce(sum(amount), 0)::int as amount
      from customer_move
      where taken_on >= ${from} and taken_on <= ${date} and kind in ('credit', 'debit')
      group by taken_on, kind
    `;
    const advanceInDays = await sql<{ taken_on: string; amount: number }>`
      select taken_on::text as taken_on, coalesce(sum(amount), 0)::int as amount
      from customer_advance
      where taken_on >= ${from} and taken_on <= ${date}
      group by taken_on
    `;
    const advanceOutDays = await sql<{ used_on: string; amount: number }>`
      select used_on::text as used_on, coalesce(sum(amount), 0)::int as amount
      from customer_advance
      where used_on >= ${from} and used_on <= ${date}
      group by used_on
    `;
    const movements = new Map<string, { credit: number; repaid: number; advanceIn: number; advanceServed: number }>();
    const movement = (day: string) => movements.get(day) ?? { credit: 0, repaid: 0, advanceIn: 0, advanceServed: 0 };
    for (const row of creditDays) {
      const day = String(row.taken_on).slice(0, 10);
      const next = movement(day);
      if (row.kind === "debit") next.repaid = Number(row.amount) || 0;
      else next.credit = Number(row.amount) || 0;
      movements.set(day, next);
    }
    for (const row of advanceInDays) {
      const day = String(row.taken_on).slice(0, 10);
      const next = movement(day);
      next.advanceIn = Number(row.amount) || 0;
      movements.set(day, next);
    }
    for (const row of advanceOutDays) {
      const day = String(row.used_on).slice(0, 10);
      const next = movement(day);
      next.advanceServed = Number(row.amount) || 0;
      movements.set(day, next);
    }
    return {
      credit: { given: position.given, paid: position.paid, unpaid: position.unpaid },
      advance,
      payouts,
      counter: counter.map((row) => {
        const day = String(row.taken_on).slice(0, 10);
        const extra = hold.get(day);
        return {
          date: day,
          amount: Number(row.amount) || 0,
          personal: (Number(row.personal) || 0) + (extra?.personalService ?? 0),
          department: (Number(row.department) || 0) + (extra?.personalDepartment ?? 0),
          bank: Number(row.bank) || 0,
        };
      }),
      movements: [...movements.entries()].map(([day, item]) => ({ date: day, ...item })),
    };
  });

export const addAdvance = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { customer: string; mobile: string; service: string; amount: number }) => {
    const customer = input.customer.trim().slice(0, 80);
    const mobile = optionalMobile(input.mobile);
    const service = input.service.trim().slice(0, 60);
    const amount = Math.round(Number(input.amount));
    if (!customer) throw new Error("Enter the customer name.");
    if (!service) throw new Error("Enter the service.");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new Error("Enter the amount received.");
    return { customer, mobile, service, amount };
  })
  .handler(async ({ context, data }) => {
    await requireMember(context.userId);
    const date = indiaToday();
    await withTransaction(async (sql) => {
      await ensureAdvanceTable(sql);
      const role = await requireMember(context.userId);
      if (role === "closer") throw new Error("This login is only for the closing.");
      if (role === "employee" && (await dayIsClosed(sql, date))) {
        throw new Error("This day is closed. A new day starts tomorrow.");
      }
      const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
      const staff = (member[0]?.name || "Staff").trim().slice(0, 80);
      await sql`insert into customer_advance (id, taken_on, user_id, staff_name, customer, mobile, service, amount)
        values (${crypto.randomUUID()}, ${date}, ${context.userId}, ${staff}, ${data.customer}, ${data.mobile}, ${data.service}, ${data.amount})`;
      await stampAdvanceHeld(sql);
    });
    return { ok: true };
  });

export const giveAdvanceService = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string; amount?: number; serviceCharge?: number; department?: number }) => {
    const id = input.id.trim();
    const serviceCharge = Math.max(0, Math.round(Number(input.serviceCharge) || 0));
    const departmentPay = Math.max(0, Math.round(Number(input.department) || 0));
    const split = serviceCharge > 0 || departmentPay > 0;
    const amount = split ? serviceCharge + departmentPay : Math.round(Number(input.amount));
    if (!id) throw new Error("That advance was not found.");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new Error("Enter the service charge and the department payment.");
    return { id, amount, serviceCharge: split ? serviceCharge : 0, department: split ? departmentPay : 0 };
  })
  .handler(async ({ context, data }) => {
    await requireMember(context.userId);
    const date = indiaToday();
    const result = await withTransaction(async (sql) => {
      await ensureAdvanceTable(sql);
      const role = await requireMember(context.userId);
      if (role === "closer") throw new Error("This login is only for the closing.");
      const rows = await sql<{ id: string; taken_on: string; user_id: string; staff_name: string; customer: string; mobile: string; service: string; amount: number; used_on: string | null }>`
        select id, taken_on::text as taken_on, user_id, staff_name, customer, mobile, service, amount, used_on::text as used_on from customer_advance where id = ${data.id}`;
      const advance = rows[0];
      if (!advance) throw new Error("That advance was not found.");
      if (advance.used_on) throw new Error("This service is already entered.");
      const full = Number(advance.amount);
      if (data.amount > full) throw new Error("That is more than the advance.");
      const taken = String(advance.taken_on).slice(0, 10);
      if (role === "employee" && (await dayIsClosed(sql, date))) {
        throw new Error("This day is closed. A new day starts tomorrow.");
      }
      const served = data.amount;
      const left = full - served;
      if (left > 0) {
        await sql`update customer_advance set amount = ${served} where id = ${data.id}`;
        await sql`insert into customer_advance (id, taken_on, user_id, staff_name, customer, mobile, service, amount)
          values (${crypto.randomUUID()}, ${taken}, ${advance.user_id}, ${advance.staff_name}, ${advance.customer}, ${advance.mobile}, ${advance.service}, ${left})`;
      }
      let entryId: string | null = null;
      if (data.serviceCharge > 0) {
        await ensureServiceTable(sql);
        const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
        const staff = (member[0]?.name || advance.staff_name || "Staff").trim().slice(0, 80);
        entryId = crypto.randomUUID();
        await sql`insert into service_entry (id, taken_on, user_id, staff_name, service, customer, mobile, amount, personal_gpay, department, bank_department, pay_mode, cash_part, credit_move_id)
          values (${entryId}, ${date}, ${context.userId}, ${staff}, ${advance.service}, ${advance.customer}, ${advance.mobile}, ${data.serviceCharge}, ${false}, ${0}, ${0}, ${"advance"}, ${null}, ${null})`;
      }
      await sql`update customer_advance set used_on = ${date}, used_entry_id = ${entryId} where id = ${data.id}`;
      if (entryId) await rollCounterDay(sql, date);
      await stampAdvanceHeld(sql);
      return { countedToday: false, left };
    });
    return { ok: true, countedToday: result.countedToday, left: result.left };
  });

export const refundAdvance = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string; amount: number; note?: string; requestKey?: string }) => {
    const id = input.id.trim();
    const amount = Math.round(Number(input.amount));
    const note = String(input.note ?? "").trim().slice(0, 120);
    const requestKey = String(input.requestKey ?? "").trim().slice(0, 80);
    if (!id) throw new Error("That advance was not found.");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new Error("Enter the refund amount.");
    return { id, amount, note, requestKey };
  })
  .handler(async ({ context, data }) => {
    await requireMember(context.userId);
    const date = indiaToday();
    const result = await withTransaction(async (sql) => {
      await ensureAdvanceTable(sql);
      const role = await requireMember(context.userId);
      if (role === "closer") throw new Error("This login is only for the closing.");
      if (role === "employee" && (await dayIsClosed(sql, date))) throw new Error("This day is closed. A new day starts tomorrow.");
      if (data.requestKey) {
        const repeat = await sql<{ id: string }>`select id from customer_advance where request_key = ${data.requestKey} limit 1`;
        if (repeat[0]) return { left: 0, refunded: 0, repeated: true };
      }
      const locked = await sql<{ id: string; taken_on: string; user_id: string; staff_name: string; customer: string; mobile: string; service: string; amount: number; used_on: string | null; refunded_on: string | null }>`
        select id, taken_on::text as taken_on, user_id, staff_name, customer, mobile, service, amount, used_on::text as used_on, refunded_on::text as refunded_on
        from customer_advance where id = ${data.id} for update
      `;
      const advance = locked[0];
      if (!advance) throw new Error("That advance was not found.");
      if (advance.used_on) throw new Error("This advance was already used for a service.");
      if (advance.refunded_on) throw new Error("This advance is already refunded.");
      const full = Number(advance.amount);
      if (data.amount > full) throw new Error("That is more than the remaining advance.");
      const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
      const staff = (member[0]?.name || "Staff").trim().slice(0, 80);
      const left = full - data.amount;
      if (left > 0) {
        await sql`update customer_advance set amount = ${data.amount}, refunded_on = ${date}, refund_note = ${data.note}, refund_staff = ${staff}, request_key = ${data.requestKey || null} where id = ${data.id}`;
        await sql`insert into customer_advance (id, taken_on, user_id, staff_name, customer, mobile, service, amount)
          values (${crypto.randomUUID()}, ${String(advance.taken_on).slice(0, 10)}, ${advance.user_id}, ${advance.staff_name}, ${advance.customer}, ${advance.mobile}, ${advance.service}, ${left})`;
      } else {
        await sql`update customer_advance set refunded_on = ${date}, refund_note = ${data.note}, refund_staff = ${staff}, request_key = ${data.requestKey || null} where id = ${data.id}`;
      }
      await stampAdvanceHeld(sql);
      return { left, refunded: data.amount, repeated: false };
    });
    return { ok: true, ...result };
  });

export const removeAdvance = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => id.trim())
  .handler(async ({ context, data: id }) => {
    const role = await requireMember(context.userId);
    const date = indiaToday();
    await withTransaction(async (sql) => {
      await ensureAdvanceTable(sql);
      const rows = await sql<{ user_id: string; taken_on: string; used_on: string | null; refunded_on: string | null }>`
        select user_id, taken_on::text as taken_on, used_on::text as used_on, refunded_on::text as refunded_on from customer_advance where id = ${id}`;
      const row = rows[0];
      if (!row) throw new Error("That advance was not found.");
      if (role === "closer") throw new Error("This login is only for the closing.");
      if (row.used_on) throw new Error("The service is already entered. Delete that charge on the counter first.");
      if (row.refunded_on) throw new Error("This advance is already refunded.");
      if (role === "employee" && row.user_id !== context.userId) throw new Error("You can delete only your own advance.");
      if (role === "employee" && String(row.taken_on).slice(0, 10) !== date) throw new Error("A past day cannot be changed.");
      if (role === "employee" && (await dayIsClosed(sql, date))) throw new Error("This day is closed. A new day starts tomorrow.");
      await sql`delete from customer_advance where id = ${id}`;
      await stampAdvanceHeld(sql);
    });
    return { ok: true };
  });

export type PaidAdvance = {
  id: string;
  date: string;
  used: string;
  staff: string;
  customer: string;
  mobile: string;
  service: string;
  amount: number;
};

export const updateAdvance = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string; customer: string; mobile: string; service: string; amount: number }) => {
    const id = input.id.trim();
    const customer = input.customer.trim().slice(0, 80);
    const mobile = optionalMobile(input.mobile);
    const service = input.service.trim().slice(0, 60);
    const amount = Math.round(Number(input.amount));
    if (!id) throw new Error("That advance was not found.");
    if (!customer) throw new Error("Enter the customer name.");
    if (!service) throw new Error("Enter the service.");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new Error("Enter the amount.");
    return { id, customer, mobile, service, amount };
  })
  .handler(async ({ context, data }) => {
    await requireAdmin(context.userId);
    await withTransaction(async (sql) => {
      await ensureAdvanceTable(sql);
      await ensureServiceTable(sql);
      const rows = await sql<{ id: string; taken_on: string; user_id: string; staff_name: string; customer: string; mobile: string; service: string; amount: number; used_on: string | null; used_entry_id: string | null; refunded_on: string | null }>`
        select id, taken_on::text as taken_on, user_id, staff_name, customer, mobile, service, amount, used_on::text as used_on, used_entry_id, refunded_on::text as refunded_on
        from customer_advance where id = ${data.id}`;
      const row = rows[0];
      if (!row) throw new Error("That advance was not found.");
      if (row.refunded_on) throw new Error("This advance is already refunded. The refund history cannot be changed.");
      const old = Number(row.amount);
      const delta = data.amount - old;
      if (row.used_on && delta !== 0) {
        const taken = String(row.taken_on).slice(0, 10);
        const siblings = await sql<{ id: string; amount: number }>`
          select id, amount from customer_advance
          where used_on is null and taken_on = ${taken} and user_id = ${row.user_id}
            and customer = ${row.customer} and service = ${row.service} and id <> ${row.id}
          order by created_at limit 1`;
        const sibling = siblings[0];
        if (delta > 0) {
          if (!sibling || Number(sibling.amount) < delta) throw new Error("That is more than the advance still held.");
          const left = Number(sibling.amount) - delta;
          if (left === 0) await sql`delete from customer_advance where id = ${sibling.id}`;
          else await sql`update customer_advance set amount = ${left} where id = ${sibling.id}`;
        } else if (sibling) {
          await sql`update customer_advance set amount = ${Number(sibling.amount) - delta} where id = ${sibling.id}`;
        } else {
          await sql`insert into customer_advance (id, taken_on, user_id, staff_name, customer, mobile, service, amount)
            values (${crypto.randomUUID()}, ${taken}, ${row.user_id}, ${row.staff_name}, ${data.customer}, ${data.mobile}, ${data.service}, ${-delta})`;
        }
      }
      await sql`update customer_advance set customer = ${data.customer}, mobile = ${data.mobile}, service = ${data.service}, amount = ${data.amount} where id = ${data.id}`;
      if (row.used_entry_id) {
        const entries = await sql<{ taken_on: string }>`select taken_on::text as taken_on from service_entry where id = ${row.used_entry_id}`;
        await sql`update service_entry set service = ${data.service}, customer = ${data.customer}, mobile = ${data.mobile}, amount = ${data.amount} where id = ${row.used_entry_id}`;
        const entryDate = entries[0]?.taken_on?.slice(0, 10);
        if (entryDate) await rollCounterDay(sql, entryDate);
      }
      await stampAdvanceHeld(sql);
    });
    return { ok: true };
  });

async function paidAdvances(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, month: string): Promise<PaidAdvance[]> {
  if (!/^\d{4}-\d{2}$/.test(month)) return [];
  const start = `${month}-01`;
  const [year, monthNo] = month.split("-").map(Number);
  const end = monthNo === 12 ? `${year + 1}-01-01` : `${year}-${String(monthNo + 1).padStart(2, "0")}-01`;
  const rows = await sql<{ id: string; taken_on: string; used_on: string; staff_name: string; customer: string; mobile: string; service: string; amount: number }>`
    select id, taken_on::text as taken_on, used_on::text as used_on, staff_name, customer, mobile, service, amount
    from customer_advance
    where used_on is not null
      and ((taken_on >= ${start} and taken_on < ${end}) or (used_on >= ${start} and used_on < ${end}))
    order by used_on desc, created_at desc
  `;
  return rows.map((row) => ({
    id: row.id,
    date: String(row.taken_on).slice(0, 10),
    used: String(row.used_on).slice(0, 10),
    staff: row.staff_name,
    customer: row.customer,
    mobile: row.mobile,
    service: row.service,
    amount: Number(row.amount),
  }));
}

export type RefundedAdvance = {
  id: string;
  date: string;
  refunded: string;
  staff: string;
  customer: string;
  mobile: string;
  service: string;
  amount: number;
  note: string;
};

async function refundedAdvances(
  sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>,
  month: string,
  today: string,
): Promise<RefundedAdvance[]> {
  const start = /^\d{4}-\d{2}$/.test(month) ? `${month}-01` : today;
  const end = /^\d{4}-\d{2}$/.test(month)
    ? (() => {
        const [year, monthNo] = month.split("-").map(Number);
        return monthNo === 12 ? `${year + 1}-01-01` : `${year}-${String(monthNo + 1).padStart(2, "0")}-01`;
      })()
    : today;
  const rows = await sql<{ id: string; taken_on: string; refunded_on: string; refund_staff: string; customer: string; mobile: string; service: string; amount: number; refund_note: string }>`
    select id, taken_on::text as taken_on, refunded_on::text as refunded_on, refund_staff, customer, mobile, service, amount, refund_note
    from customer_advance
    where refunded_on is not null
      and ((refunded_on >= ${start} and refunded_on < ${end}) or refunded_on = ${today})
    order by refunded_on desc, created_at desc
  `;
  return rows.map((row) => ({
    id: row.id,
    date: String(row.taken_on).slice(0, 10),
    refunded: String(row.refunded_on).slice(0, 10),
    staff: row.refund_staff,
    customer: row.customer,
    mobile: row.mobile,
    service: row.service,
    amount: Number(row.amount),
    note: row.refund_note || "",
  }));
}

async function ensureAdvanceTable(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  await sql.query(
    `create table if not exists customer_advance (
      id text primary key,
      taken_on date not null,
      user_id text not null,
      staff_name text not null,
      customer text not null,
      mobile text not null,
      service text not null,
      amount integer not null,
      used_on date,
      used_entry_id text,
      created_at timestamptz not null default now()
    )`,
  );
  await sql.query(`create index if not exists customer_advance_taken_on on customer_advance (taken_on)`);
  await sql.query(`alter table customer_advance add column if not exists refunded_on date`);
  await sql.query(`alter table customer_advance add column if not exists refund_note text not null default ''`);
  await sql.query(`alter table customer_advance add column if not exists refund_staff text not null default ''`);
  await sql.query(`alter table customer_advance add column if not exists request_key text`);
  await sql.query(`create unique index if not exists customer_advance_request_key on customer_advance (request_key) where request_key is not null`);
}

async function openAdvances(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, userId: string): Promise<OpenAdvance[]> {
  const rows = await sql<{ id: string; taken_on: string; user_id: string; staff_name: string; customer: string; mobile: string; service: string; amount: number }>`
    select id, taken_on::text as taken_on, user_id, staff_name, customer, mobile, service, amount
    from customer_advance where used_on is null and refunded_on is null order by taken_on, created_at
  `;
  return rows.map((row) => ({
    id: row.id,
    date: String(row.taken_on).slice(0, 10),
    staff: row.staff_name,
    customer: row.customer,
    mobile: row.mobile,
    service: row.service,
    amount: Number(row.amount),
    mine: row.user_id === userId,
  }));
}

async function stampAdvanceHeld(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, extraDates: string[] = []) {
  const released = await releaseAdvanceCharges(sql);
  const healed = [...new Set([...(await healAdvanceEntries(sql)), ...extraDates, ...released])];
  const current = await sql<{ data: LedgerData | string; touches: Record<string, string> | string }>`
    select data, touches from centre_book where id = 'centre' for update
  `;
  const row = readRow(current[0]);
  if (!row) return;
  let data = row.data;
  const touches = { ...(row.touches ?? {}) };
  const now = new Date().toISOString();
  if (healed.length > 0) {
    const synced = await resyncCounterSplits(sql, data);
    data = synced.book;
    for (const date of healed) touches[`day:${date}`] = now;
  }
  const advances = await sql<{ taken_on: string; used_on: string | null; refunded_on: string | null; amount: number }>`
    select taken_on::text as taken_on, used_on::text as used_on, refunded_on::text as refunded_on, amount from customer_advance
  `;
  const ordered = [...(data.cashCloses ?? [])].sort((a, b) => (a.date < b.date ? -1 : 1));
  let previous = "";
  let changed = false;
  const cashCloses = ordered.map((close) => {
    const held = heldOn(advances, close.date);
    const served = servedSince(advances, previous, close.date);
    const advanceIn = advanceTakenSince(advances, previous, close.date);
    const advanceRefunded = refundedSince(advances, previous, close.date);
    previous = close.date;
    if ((close.advanceHeld ?? 0) === held && (close.advanceServed ?? 0) === served && (close.advanceIn ?? 0) === advanceIn && (close.advanceRefunded ?? 0) === advanceRefunded) return close;
    changed = true;
    touches[close.date] = now;
    return { ...close, advanceHeld: held, advanceServed: served, advanceIn, advanceRefunded };
  });
  if (!changed && healed.length === 0) return;
  await writeBook(sql, { ...data, cashCloses }, touches);
}

function heldOn(
  advances: { taken_on: string; used_on: string | null; refunded_on?: string | null; amount: number }[],
  asOf: string,
) {
  return advances.reduce((sum, item) => {
    const taken = String(item.taken_on).slice(0, 10);
    const used = item.used_on ? String(item.used_on).slice(0, 10) : "";
    const refunded = item.refunded_on ? String(item.refunded_on).slice(0, 10) : "";
    if (taken > asOf || (used && used <= asOf) || (refunded && refunded <= asOf)) return sum;
    return sum + Number(item.amount);
  }, 0);
}

function advanceTakenSince(
  advances: { taken_on: string; used_on: string | null; amount: number }[],
  previous: string,
  closeDate: string,
) {
  if (!previous) return 0;
  return advances.reduce((sum, item) => {
    const taken = String(item.taken_on).slice(0, 10);
    if (taken <= previous || taken > closeDate) return sum;
    return sum + Number(item.amount);
  }, 0);
}

function servedSince(
  advances: { taken_on: string; used_on: string | null; amount: number }[],
  previous: string,
  closeDate: string,
) {
  if (!previous) return 0;
  return advances.reduce((sum, item) => {
    const used = item.used_on ? String(item.used_on).slice(0, 10) : "";
    if (!used || used > closeDate || used <= previous) return sum;
    return sum + Number(item.amount);
  }, 0);
}

function refundedSince(
  advances: { refunded_on?: string | null; amount: number }[],
  previous: string,
  closeDate: string,
) {
  if (!previous) return 0;
  return advances.reduce((sum, item) => {
    const refunded = item.refunded_on ? String(item.refunded_on).slice(0, 10) : "";
    if (!refunded || refunded > closeDate || refunded <= previous) return sum;
    return sum + Number(item.amount);
  }, 0);
}

let advanceReleaseAt = 0;

async function releaseAdvanceCharges(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>): Promise<string[]> {
  const now = Date.now();
  if (now - advanceReleaseAt < 10 * 60 * 1000) return [];
  advanceReleaseAt = now;
  await ensureServiceTable(sql);
  const rows = await sql<{ taken_on: string }>`
    select e.taken_on::text as taken_on
    from customer_advance a
    join service_entry e on e.id = a.used_entry_id
    where a.used_entry_id is not null and e.pay_mode <> 'advance'
  `;
  if (rows.length === 0) return [];
  await sql`delete from service_entry e using customer_advance a where a.used_entry_id = e.id and e.pay_mode <> 'advance'`;
  await sql`update customer_advance a set used_entry_id = null where a.used_entry_id is not null and not exists (select 1 from service_entry e where e.id = a.used_entry_id)`;
  const dates = [...new Set(rows.map((row) => String(row.taken_on).slice(0, 10)))];
  await rollCounterDay(sql, dates[0] ?? indiaToday());
  return dates;
}

async function healAdvanceEntries(_sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>): Promise<string[]> {
  void _sql;
  return [];
}

async function reopenAdvance(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, entryId: string) {
  await ensureAdvanceTable(sql);
  await sql`update customer_advance set used_on = null, used_entry_id = null where used_entry_id = ${entryId}`;
}

export type PayoutRow = CentrePayout & { mine: boolean };

export const listCentrePayouts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Pick a date.");
    return date;
  })
  .handler(async ({ context, data: date }) => {
    const role = await requireMember(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const rows = await readPayouts(sql, context.userId);
    const bookRow = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
    const stored = bookRow[0] ? asJson(bookRow[0].data) : null;
    const saved = (stored?.payouts ?? []).map((item) => ({ ...item, mine: false }));
    const list = rows.length > 0 ? rows : saved;
    const closed = await dayIsClosed(sql, date);
    return {
      role,
      closed,
      rows: role === "employee" ? list.filter((row) => row.date === date && row.mine) : list,
    };
  });

export const addCentrePayout = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { date: string; category: string; amount: number; note: string }) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("Pick a date.");
    const category = PAYOUT_KINDS.some((item) => item.id === input.category) ? input.category : "";
    const amount = Math.round(Number(input.amount));
    const note = input.note.trim().slice(0, 80);
    if (!category) throw new Error("Choose what was paid.");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new Error("Enter the amount.");
    if (category === "other" && !note) throw new Error("Write what was paid.");
    return { date: input.date, category, amount, note };
  })
  .handler(async ({ context, data }) => {
    const role = await requireMember(context.userId);
    await withTransaction(async (sql) => {
      await ensurePayoutTable(sql);
      if (role === "employee" && data.date !== indiaToday()) throw new Error("A past day cannot be changed.");
      if (role === "closer" && (await dayIsAccepted(sql, data.date))) throw new Error("This closing is accepted.");
      if (role === "employee" && (await dayIsClosed(sql, data.date))) throw new Error("This day is closed. A new day starts tomorrow.");
      const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
      const staff = (member[0]?.name || "Staff").trim().slice(0, 80);
      await sql`insert into centre_payout (id, taken_on, user_id, staff_name, category, amount, note)
        values (${crypto.randomUUID()}, ${data.date}, ${context.userId}, ${staff}, ${data.category}, ${data.amount}, ${data.note})`;
    });
    return { ok: true };
  });

export const removeCentrePayout = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => {
    const trimmed = id.trim();
    if (!trimmed) throw new Error("That payment was not found.");
    return trimmed;
  })
  .handler(async ({ context, data: id }) => {
    const role = await requireMember(context.userId);
    await withTransaction(async (sql) => {
      await ensurePayoutTable(sql);
      const rows = await sql<{ user_id: string; taken_on: string }>`
        select user_id, taken_on::text as taken_on from centre_payout where id = ${id}`;
      const row = rows[0];
      if (!row) throw new Error("That payment was not found.");
      const date = String(row.taken_on).slice(0, 10);
      if (role === "employee" && row.user_id !== context.userId) throw new Error("You can delete only your own payment.");
      if (role === "employee" && date !== indiaToday()) throw new Error("A past day cannot be changed.");
      if (role === "closer" && (await dayIsAccepted(sql, date))) throw new Error("This closing is accepted.");
      if (role === "employee" && (await dayIsClosed(sql, date))) throw new Error("This day is closed. A new day starts tomorrow.");
      await sql`delete from centre_payout where id = ${id}`;
    });
    return { ok: true };
  });

export type DiaryLine = {
  id: string;
  date: string;
  note: string;
  customer: string;
  mobile: string;
  by: string;
  mine: boolean;
  done: boolean;
};

export const diaryDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: { date: string; q?: string }) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("Pick a date.");
    const q = (input.q ?? "").replace(/[%_]/g, "").trim().slice(0, 40);
    return { date: input.date, q };
  })
  .handler(async ({ context, data }) => {
    const role = await requireMember(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureDiaryTable(sql);
    if (data.q) {
      const like = `%${data.q}%`;
      const rows = await sql<DiarySql>`
        select id, for_date::text as for_date, note, customer, mobile, staff_name, user_id, done_at::text as done_at
        from centre_diary
        where (${role} = 'admin' or user_id = ${context.userId})
          and (note ilike ${like} or customer ilike ${like} or mobile like ${like})
        order by for_date desc, created_at desc
        limit 40
      `;
      return { role, earlier: [], day: [], coming: [], found: rows.map((row) => diaryLine(row, context.userId)) };
    }
    const earlier = await sql<DiarySql>`
      select id, for_date::text as for_date, note, customer, mobile, staff_name, user_id, done_at::text as done_at
      from centre_diary
      where done_at is null and for_date < ${data.date}::date
        and (${role} = 'admin' or user_id = ${context.userId})
      order by for_date, created_at
      limit 30
    `;
    const day = await sql<DiarySql>`
      select id, for_date::text as for_date, note, customer, mobile, staff_name, user_id, done_at::text as done_at
      from centre_diary
      where for_date = ${data.date}::date
        and (${role} = 'admin' or user_id = ${context.userId})
      order by done_at nulls first, created_at
    `;
    const coming = await sql<DiarySql>`
      select id, for_date::text as for_date, note, customer, mobile, staff_name, user_id, done_at::text as done_at
      from centre_diary
      where done_at is null and for_date > ${data.date}::date and for_date <= (${data.date}::date + interval '7 days')
        and (${role} = 'admin' or user_id = ${context.userId})
      order by for_date, created_at
      limit 20
    `;
    const map = (rows: DiarySql[]) => rows.map((row) => diaryLine(row, context.userId));
    return { role, earlier: map(earlier), day: map(day), coming: map(coming), found: [] };
  });

export const addDiary = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { date: string; note: string; customer: string; mobile: string }) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("Pick a date.");
    const note = input.note.trim().slice(0, 240);
    const customer = input.customer.trim().slice(0, 80);
    const mobile = optionalMobile(input.mobile);
    if (!note) throw new Error("Write the note.");
    return { date: input.date, note, customer, mobile };
  })
  .handler(async ({ context, data }) => {
    const role = await requireMember(context.userId);
    if (role === "closer") throw new Error("This login is only for the closing.");
    await withTransaction(async (sql) => {
      await ensureDiaryTable(sql);
      const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
      const staff = (member[0]?.name || "Staff").trim().slice(0, 80);
      await sql`insert into centre_diary (id, for_date, note, customer, mobile, user_id, staff_name)
        values (${crypto.randomUUID()}, ${data.date}, ${data.note}, ${data.customer}, ${data.mobile}, ${context.userId}, ${staff})`;
    });
    return { ok: true };
  });

export const setDiaryDone = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string; done: boolean }) => {
    const id = input.id.trim();
    if (!id) throw new Error("That note was not found.");
    return { id, done: Boolean(input.done) };
  })
  .handler(async ({ context, data }) => {
    const role = await requireMember(context.userId);
    await withTransaction(async (sql) => {
      await ensureDiaryTable(sql);
      const rows = await sql<{ user_id: string }>`select user_id from centre_diary where id = ${data.id}`;
      const row = rows[0];
      if (!row) throw new Error("That note was not found.");
      if (role === "closer") throw new Error("This login is only for the closing.");
      if (role === "employee" && row.user_id !== context.userId) throw new Error("You can change only your own note.");
      if (data.done) await sql`update centre_diary set done_at = now() where id = ${data.id}`;
      else await sql`update centre_diary set done_at = null where id = ${data.id}`;
    });
    return { ok: true };
  });

export const removeDiary = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => {
    const trimmed = id.trim();
    if (!trimmed) throw new Error("That note was not found.");
    return trimmed;
  })
  .handler(async ({ context, data: id }) => {
    const role = await requireMember(context.userId);
    await withTransaction(async (sql) => {
      await ensureDiaryTable(sql);
      const rows = await sql<{ user_id: string }>`select user_id from centre_diary where id = ${id}`;
      const row = rows[0];
      if (!row) throw new Error("That note was not found.");
      if (role === "closer") throw new Error("This login is only for the closing.");
      if (role === "employee" && row.user_id !== context.userId) throw new Error("You can delete only your own note.");
      await sql`delete from centre_diary where id = ${id}`;
    });
    return { ok: true };
  });

type DiarySql = {
  id: string;
  for_date: string;
  note: string;
  customer: string;
  mobile: string;
  staff_name: string;
  user_id: string;
  done_at: string | null;
};

function diaryLine(row: DiarySql, userId: string): DiaryLine {
  return {
    id: row.id,
    date: String(row.for_date).slice(0, 10),
    note: row.note,
    customer: row.customer || "",
    mobile: row.mobile || "",
    by: row.staff_name,
    mine: row.user_id === userId,
    done: Boolean(row.done_at),
  };
}

async function ensureDiaryTable(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  await sql.query(
    `create table if not exists centre_diary (
      id text primary key,
      for_date date not null,
      note text not null,
      customer text not null default '',
      mobile text not null default '',
      user_id text not null,
      staff_name text not null,
      done_at timestamptz,
      created_at timestamptz not null default now()
    )`,
  );
  await sql.query(`create index if not exists centre_diary_date on centre_diary (for_date)`);
}

async function ensurePayoutTable(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  await sql.query(
    `create table if not exists centre_payout (
      id text primary key,
      taken_on date not null,
      user_id text not null,
      staff_name text not null,
      category text not null,
      amount integer not null,
      note text not null default '',
      created_at timestamptz not null default now()
    )`,
  );
  await sql.query(`create index if not exists centre_payout_taken_on on centre_payout (taken_on)`);
}

async function readPayouts(
  sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>,
  userId: string,
): Promise<PayoutRow[]> {
  await ensurePayoutTable(sql);
  const rows = await sql<{ id: string; taken_on: string; category: string; amount: number; note: string; staff_name: string; user_id: string }>`
    select id, taken_on::text as taken_on, category, amount, note, staff_name, user_id
    from centre_payout order by taken_on, created_at
  `;
  return rows.map((row) => ({
    id: row.id,
    date: String(row.taken_on).slice(0, 10),
    category: row.category,
    amount: Number(row.amount) || 0,
    note: row.note || "",
    by: row.staff_name,
    mine: row.user_id === userId,
  }));
}

export const loadSharedBook = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const role = await requireMember(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const rows = await sql<{ data: LedgerData; touches: Record<string, string> }>`
      select data, touches from centre_book where id = 'centre'
    `;
    const row = rows[0];
    if (!row) return null;
    let stored = asJson(row.data);
    const savedPayouts = stored.payouts ?? [];
    delete stored.payouts;
    const fromTable = role === "employee" ? [] : (await readPayouts(sql, context.userId)).map(({ mine: _mine, ...item }) => item);
    if (role === "admin" && fromTable.length === 0 && savedPayouts.length > 0) {
      await replacePayouts(sql, savedPayouts, context.userId);
    }
    const payouts = role === "employee" ? [] : fromTable.length > 0 ? fromTable : savedPayouts;
    const storedBook = role === "admin" ? stored : role === "closer" ? closerView(stored) : staffView(stored);
    const book = { ...storedBook, payouts: role === "employee" ? [] : payouts };
    return { book, touches: role === "employee" ? {} : (asJson(row.touches) ?? {}) } satisfies SharedBook;
  });

export type ServiceLine = {
  id: string;
  staff: string;
  service: string;
  customer: string;
  mobile: string;
  amount: number;
  personalGpay: boolean;
  department: number;
  bankDepartment: number;
  payMode: "" | "cash" | "gpay" | "mixed" | "credit" | "advance";
  cashPart: number | null;
};

export const addServiceEntry = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { service: string; customer: string; mobile: string; amount: number; personalGpay?: boolean; department?: number; bankDepartment?: number; payMode?: string; cashPart?: number }) => {
    const service = input.service.trim().slice(0, 60);
    const customer = input.customer.trim().slice(0, 80);
    const mobile = optionalMobile(input.mobile);
    const amount = Math.round(Number(input.amount));
    const personalGpay = Boolean(input.personalGpay);
    const department = departmentFee(personalGpay, input.department);
    const bankDepartment = departmentFee(true, input.bankDepartment);
    if (!service) throw new Error("Enter the service.");
    if (!customer) throw new Error("Enter the customer name.");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new Error("Enter the service charge.");
    const split = paySplit(amount, input.payMode, input.cashPart, personalGpay);
    return { service, customer, mobile, amount, personalGpay, department, bankDepartment, ...split };
  })
  .handler(async ({ context, data }) => {
    await requireMember(context.userId);
    const date = indiaToday();
    const total = await withTransaction(async (sql) => {
      await ensureServiceTable(sql);
      const role = await requireMember(context.userId);
      if (role === "closer") throw new Error("This login cannot enter a charge.");
      if (role === "employee" && (await dayIsClosed(sql, date))) {
        throw new Error("This day is closed. A new day starts tomorrow.");
      }
      const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
      const staff = (member[0]?.name || "Staff").trim().slice(0, 80);
      const id = crypto.randomUUID();
      await sql`insert into service_entry (id, taken_on, user_id, staff_name, service, customer, mobile, amount, personal_gpay, department, bank_department, pay_mode, cash_part)
        values (${id}, ${date}, ${context.userId}, ${staff}, ${data.service}, ${data.customer}, ${data.mobile}, ${data.amount}, ${data.personalGpay}, ${data.department}, ${data.bankDepartment}, ${data.payMode}, ${data.cashPart})`;
      await rollCounterDay(sql, date);
      const mine = await sql<{ total: number }>`
        select coalesce(sum(amount), 0)::int as total from service_entry
        where taken_on = ${date} and user_id = ${context.userId}`;
      return Number(mine[0]?.total ?? 0);
    });
    try {
      const { getSql } = await import("@/lib/db");
      const sql = await getSql();
      const fresh = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
      const book = fresh[0] ? asJson(fresh[0].data) : null;
      if (book?.centreName) await backupOnceToday(sql, book);
    } catch {
      // A backup problem must not block the charge.
    }
    return { total };
  });

export type GpayLine = {
  date: string;
  staff: string;
  customer: string;
  mobile: string;
  service: string;
  amount: number;
  department: number;
  repayment: number;
};

export const personalGpayMonth = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((month: string) => {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("Pick a month.");
    return month;
  })
  .handler(async ({ context, data: month }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureServiceTable(sql);
    const rows = await sql<{ taken_on: string; staff: string; customer: string; mobile: string; service: string; amount: number; department: number }>`
      select taken_on::text as taken_on, staff_name as staff, customer, mobile, service, amount, department
      from service_entry
      where personal_gpay and to_char(taken_on, 'YYYY-MM') = ${month}
      order by taken_on desc, created_at desc
    `;
    return {
      lines: rows.map((row) => ({
        date: String(row.taken_on).slice(0, 10),
        staff: row.staff,
        customer: row.customer,
        mobile: row.mobile,
        service: row.service,
        amount: Number(row.amount) || 0,
        department: Number(row.department) || 0,
        repayment: 0,
      })),
    };
  });

export const personalGpaySpan = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: { from: string; to: string }) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.from) || !/^\d{4}-\d{2}-\d{2}$/.test(input.to)) throw new Error("Pick the dates.");
    return input.from <= input.to ? input : { from: input.to, to: input.from };
  })
  .handler(async ({ context, data }) => {
    const role = await requireMember(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureServiceTable(sql);
    await ensureCustomerTable(sql);
    const today = indiaToday();
    const from = role === "employee" ? today : data.from;
    const to = role === "employee" ? today : data.to;
    const rows = await sql<{ taken_on: string; staff: string; customer: string; mobile: string; service: string; amount: number; department: number }>`
      select taken_on::text as taken_on, staff_name as staff, customer, mobile, service, amount, department
      from service_entry
      where personal_gpay and taken_on >= ${from} and taken_on <= ${to}
        and (${role !== "employee"}::boolean or user_id = ${context.userId})
      order by taken_on desc, created_at desc
    `;
    const repayments = await sql<{ taken_on: string; staff: string; customer: string; mobile: string; amount: number }>`
      select taken_on::text as taken_on, staff_name as staff, customer, mobile, amount
      from customer_move
      where kind = 'debit' and personal_gpay and taken_on >= ${from} and taken_on <= ${to}
        and (${role !== "employee"}::boolean or user_id = ${context.userId})
      order by taken_on desc, created_at desc
    `;
    const lines = [
      ...rows.map((row) => ({
        date: String(row.taken_on).slice(0, 10),
        staff: row.staff,
        customer: row.customer,
        mobile: row.mobile,
        service: row.service,
        amount: Number(row.amount) || 0,
        department: Number(row.department) || 0,
        repayment: 0,
      })),
      ...repayments.map((row) => ({
        date: String(row.taken_on).slice(0, 10),
        staff: row.staff,
        customer: row.customer,
        mobile: row.mobile,
        service: "Credit repayment",
        amount: 0,
        department: 0,
        repayment: Number(row.amount) || 0,
      })),
    ].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return { role, from, to, lines };
  });

async function ensureNoticeTables(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  await sql.query(
    `create table if not exists centre_notice (
      id text primary key,
      body text not null,
      author text not null,
      created_at timestamptz not null default now()
    )`,
  );
  await sql.query(`alter table centre_notice add column if not exists audience text not null default 'all'`);
  await sql.query(
    `create table if not exists centre_notice_seen (
      user_id text not null,
      notice_id text not null,
      primary key (user_id, notice_id)
    )`,
  );
}

function noticeFor(audience: string, employeeId: string, desk: string): boolean {
  if (!audience || audience === "all") return true;
  const parts = audience.split(",");
  return parts.includes(`desk:${desk}`) || parts.includes(`staff:${employeeId}`);
}

function audienceLabel(audience: string, names: Map<string, string>): string {
  if (!audience || audience === "all") return "Everyone";
  return audience
    .split(",")
    .map((part) => {
      if (part === "desk:aadhaar") return "Aadhaar desk";
      if (part === "desk:service") return "Service desk";
      if (part === "desk:support") return "Support desk";
      if (part.startsWith("staff:")) return names.get(part.slice(6)) ?? "Staff";
      return "";
    })
    .filter(Boolean)
    .join(", ");
}

export const listNotices = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const role = await requireMember(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureNoticeTables(sql);
    const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
    const bookRow = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
    const book = bookRow[0] ? asJson(bookRow[0].data) : null;
    const people = book?.employees ?? [];
    const names = new Map(people.map((person) => [person.id, person.name]));
    const mine = people.find((person) => person.name.trim().toLowerCase() === (member[0]?.name ?? "").trim().toLowerCase());
    const { deskOf } = await import("@/lib/ledger/calc");
    const desk = mine ? deskOf(mine) : "service";
    const rows = await sql<{ id: string; body: string; author: string; audience: string; at: string }>`
      select id, body, author, audience, created_at::text as at from centre_notice order by created_at desc limit 80
    `;
    const seen = await sql<{ notice_id: string }>`select notice_id from centre_notice_seen where user_id = ${context.userId}`;
    const seenIds = new Set(seen.map((row) => row.notice_id));
    const visible = rows.filter((row) => role === "admin" || noticeFor(row.audience || "all", mine?.id ?? "", desk));
    const lines = visible.slice(0, 30).map((row) => ({
      id: row.id,
      body: row.body,
      author: row.author,
      to: audienceLabel(row.audience || "all", names),
      at: String(row.at).slice(0, 16).replace("T", " "),
    }));
    return { unread: visible.filter((row) => !seenIds.has(row.id)).length, lines };
  });

export const markNoticesSeen = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const role = await requireMember(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureNoticeTables(sql);
    if (role === "admin") {
      await sql`
        insert into centre_notice_seen (user_id, notice_id)
        select ${context.userId}, id from centre_notice
        on conflict (user_id, notice_id) do nothing
      `;
      return { ok: true };
    }
    const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
    const bookRow = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
    const book = bookRow[0] ? asJson(bookRow[0].data) : null;
    const mine = (book?.employees ?? []).find((person) => person.name.trim().toLowerCase() === (member[0]?.name ?? "").trim().toLowerCase());
    const { deskOf } = await import("@/lib/ledger/calc");
    const desk = mine ? deskOf(mine) : "service";
    const rows = await sql<{ id: string; audience: string }>`select id, audience from centre_notice`;
    const ids = rows.filter((row) => noticeFor(row.audience || "all", mine?.id ?? "", desk)).map((row) => row.id);
    for (const id of ids) {
      await sql`
        insert into centre_notice_seen (user_id, notice_id) values (${context.userId}, ${id})
        on conflict (user_id, notice_id) do nothing
      `;
    }
    return { ok: true };
  });

export const addNotice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { body: string; to: string[] }) => {
    const text = String(input?.body ?? "").trim().slice(0, 400);
    if (!text) throw new Error("Write the message.");
    const allowed = new Set(["all", "desk:aadhaar", "desk:service", "desk:support"]);
    const to = [...new Set((input?.to ?? []).map((item) => String(item).trim()).filter((item) => allowed.has(item) || /^staff:[A-Za-z0-9_-]+$/.test(item)))];
    if (to.length === 0) throw new Error("Choose who should get this message.");
    return { body: text, to: to.includes("all") ? ["all"] : to };
  })
  .handler(async ({ context, data }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureNoticeTables(sql);
    const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
    const audience = data.to.join(",");
    await sql`insert into centre_notice (id, body, author, audience) values (${crypto.randomUUID()}, ${data.body}, ${member[0]?.name || "Admin"}, ${audience})`;
    return { ok: true };
  });

export const removeNotice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => {
    const value = id.trim();
    if (!value) throw new Error("That message was not found.");
    return value;
  })
  .handler(async ({ context, data }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await sql`delete from centre_notice where id = ${data}`;
    return { ok: true };
  });

export const serviceDay = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Pick a date.");
    return date;
  })
  .handler(async ({ context, data: date }) => {
    const role = await requireMember(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureServiceTable(sql);
    const closed = await dayIsClosed(sql, date);
    if (role === "employee") {
      const rows = await sql<ServiceLine>`
        select id, staff_name as staff, service, customer, mobile, amount, personal_gpay as "personalGpay", department, bank_department as "bankDepartment", pay_mode as "payMode", cash_part as "cashPart"
        from service_entry where taken_on = ${date} and user_id = ${context.userId}
        order by created_at desc`;
      const lines = rows.map(shapeServiceLine);
      return { role, total: lines.reduce((sum, line) => sum + line.amount, 0), lines, closed };
    }
    const lines = await sql<ServiceLine>`
      select id, staff_name as staff, service, customer, mobile, amount, personal_gpay as "personalGpay", department, bank_department as "bankDepartment", pay_mode as "payMode", cash_part as "cashPart"
      from service_entry where taken_on = ${date} order by created_at desc`;
    return {
      role,
      total: lines.reduce((sum, line) => sum + Number(line.amount), 0),
      lines: lines.map(shapeServiceLine),
      closed,
    };
  });

export const removeServiceEntry = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => id.trim())
  .handler(async ({ context, data: id }) => {
    await requireAdmin(context.userId);
    await withTransaction(async (sql) => {
      await ensureServiceTable(sql);
      const rows = await sql<{ taken_on: string; credit_move_id: string | null }>`select taken_on::text as taken_on, credit_move_id from service_entry where id = ${id}`;
      if (rows[0]?.credit_move_id) throw new Error("This service charge belongs to a credit. Delete the credit, not this line.");
      await sql`delete from service_entry where id = ${id}`;
      await reopenAdvance(sql, id);
      const date = rows[0]?.taken_on?.slice(0, 10);
      if (date) await rollCounterDay(sql, date);
      await stampAdvanceHeld(sql);
    });
    return { ok: true };
  });

export const updateServiceEntry = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { id: string; service: string; customer: string; mobile: string; amount: number; personalGpay?: boolean; department?: number; bankDepartment?: number; payMode?: string; cashPart?: number }) => {
    const id = input.id.trim();
    const service = input.service.trim().slice(0, 60);
    const customer = input.customer.trim().slice(0, 80);
    const mobile = optionalMobile(input.mobile);
    const amount = Math.round(Number(input.amount));
    const personalGpay = Boolean(input.personalGpay);
    const department = departmentFee(personalGpay, input.department);
    const bankDepartment = departmentFee(true, input.bankDepartment);
    if (!id) throw new Error("That charge was not found.");
    if (!service) throw new Error("Enter the service.");
    if (!customer) throw new Error("Enter the customer name.");
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) throw new Error("Enter the service charge.");
    const split = paySplit(amount, input.payMode, input.cashPart, personalGpay);
    return { id, service, customer, mobile, amount, personalGpay, department, bankDepartment, ...split };
  })
  .handler(async ({ context, data }) => {
    const role = await requireMember(context.userId);
    await withTransaction(async (sql) => {
      await ensureServiceTable(sql);
      const rows = await sql<{ user_id: string; taken_on: string; credit_move_id: string | null; pay_mode: string }>`
        select user_id, taken_on::text as taken_on, credit_move_id, pay_mode from service_entry where id = ${data.id}`;
      const row = rows[0];
      if (!row) throw new Error("That charge was not found.");
      if (row.credit_move_id) throw new Error("This service charge belongs to a credit. Change the credit, not this line.");
      if (row.pay_mode === "advance") throw new Error("This service charge belongs to an advance. Delete the line and enter the service again.");
      if (role === "closer") throw new Error("This login cannot change a charge.");
      if (role === "employee" && row.user_id !== context.userId) throw new Error("You can edit only your own charge.");
      if (role === "employee" && (await dayIsClosed(sql, row.taken_on.slice(0, 10)))) {
        throw new Error("This day is closed. A new day starts tomorrow.");
      }
      if (role === "employee" && row.taken_on.slice(0, 10) !== indiaToday()) throw new Error("A past day cannot be changed.");
      await ensureAdvanceTable(sql);
      const linked = await sql<{ id: string }>`select id from customer_advance where used_entry_id = ${data.id}`;
      if (linked[0] && data.personalGpay) throw new Error("This charge was paid in advance. It is already in the centre, not a personal GPay.");
      await sql`update service_entry set service = ${data.service}, customer = ${data.customer}, mobile = ${data.mobile}, amount = ${data.amount}, personal_gpay = ${data.personalGpay}, department = ${data.department}, bank_department = ${data.bankDepartment}, pay_mode = ${data.payMode}, cash_part = ${data.cashPart} where id = ${data.id}`;
      await sql`update customer_advance set service = ${data.service}, customer = ${data.customer}, mobile = ${data.mobile}, amount = ${data.amount} where used_entry_id = ${data.id}`;
      await rollCounterDay(sql, row.taken_on.slice(0, 10));
      await stampAdvanceHeld(sql);
    });
    return { ok: true };
  });

async function closeOn(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, date: string): Promise<CashClose | null> {
  const rows = await sql<{ close: CashClose | string | null }>`
    select c.value as close
    from centre_book,
    lateral jsonb_array_elements(coalesce(data->'cashCloses', '[]'::jsonb)) as c(value)
    where id = 'centre' and c.value->>'date' = ${date}
    limit 1
  `;
  const close = rows[0]?.close;
  if (!close) return null;
  return typeof close === "string" ? (JSON.parse(close) as CashClose) : close;
}

async function dayIsClosed(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, date: string) {
  const close = await closeOn(sql, date);
  if (!close) return false;
  return Boolean(close.accepted) || (countStarted(close) && !close.draft);
}

async function dayIsAccepted(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, date: string) {
  const close = await closeOn(sql, date);
  return Boolean(close?.accepted);
}

async function ensureLoginTable(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  await sql.query(
    `create table if not exists login_log (
      id text primary key,
      user_id text not null,
      name text not null,
      role text not null,
      at timestamptz not null default now()
    )`,
  );
  await sql.query(`alter table login_log add column if not exists device text not null default ''`);
  await sql.query(`alter table login_log add column if not exists place text not null default ''`);
  await sql.query(`alter table login_log add column if not exists ip text not null default ''`);
  await sql.query(`alter table login_log add column if not exists screen text not null default ''`);
}

function deviceLabel(agent: string, mobile: string | null) {
  let device = "Unknown device";
  if (/iPad/i.test(agent)) device = "iPad";
  else if (/iPhone/i.test(agent)) device = "iPhone";
  else if (/Android/i.test(agent)) device = /Mobile/i.test(agent) ? "Android phone" : "Android tablet";
  else if (/Windows/i.test(agent)) device = "Windows computer";
  else if (/Mac OS/i.test(agent)) device = "Mac";
  else if (/CrOS/i.test(agent)) device = "Chromebook";
  else if (/Linux/i.test(agent)) device = "Linux computer";
  if (mobile === "?1" && !/phone|iPhone|iPad|Android/i.test(device)) device = `${device} phone`;
  let browser = "";
  if (/Edg\//i.test(agent)) browser = "Edge";
  else if (/OPR\//i.test(agent) || /Opera/i.test(agent)) browser = "Opera";
  else if (/Chrome\//i.test(agent)) browser = "Chrome";
  else if (/Firefox\//i.test(agent)) browser = "Firefox";
  else if (/Safari\//i.test(agent)) browser = "Safari";
  return browser ? `${browser} on ${device}` : device;
}

function isAppHost(ip: string) {
  const match = /^(\d+)\.(\d+)\./.exec(ip);
  if (!match) return false;
  const first = Number(match[1]);
  const second = Number(match[2]);
  return first === 8 && second >= 228 && second <= 237;
}

function listedIps(value: string | null) {
  return (value ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function clientIp(headers: Headers) {
  const candidates = [
    ...listedIps(headers.get("cf-connecting-ip")),
    ...listedIps(headers.get("true-client-ip")),
    ...listedIps(headers.get("x-vercel-forwarded-for")),
    ...listedIps(headers.get("x-real-ip")),
    ...listedIps(headers.get("x-forwarded-for")),
  ];
  const usable = candidates.filter(
    (ip) => ip !== "::1" && !ip.startsWith("127.") && !ip.startsWith("10.") && !ip.startsWith("192.168.") && !ip.startsWith("172.") && !isAppHost(ip),
  );
  return (usable[0] ?? "").slice(0, 64);
}

async function networkPlace(ip: string) {
  if (!ip) return "";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1500);
  try {
    const response = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, { signal: ctrl.signal });
    if (!response.ok) return "";
    const data = (await response.json()) as { success?: boolean; city?: string; region?: string; country?: string };
    if (data.success === false) return "";
    return [data.city, data.region, data.country].filter(Boolean).join(", ").slice(0, 120);
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

export const recordLogin = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { screen?: string } | undefined) => ({ screen: (input?.screen ?? "").slice(0, 40) }))
  .handler(async ({ context, data }) => {
    const role = await requireMember(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureLoginTable(sql);
    const recent = await sql<{ id: string }>`
      select id from login_log where user_id = ${context.userId} and at > now() - interval '2 minutes' limit 1
    `;
    if (recent[0]) return { ok: true };
    const { getRequest } = await import("@tanstack/react-start/server");
    const request = getRequest();
    const headers = request?.headers;
    const device = headers ? deviceLabel(headers.get("user-agent") ?? "", headers.get("sec-ch-ua-mobile")) : "";
    const ip = headers ? clientIp(headers) : "";
    const place = await networkPlace(ip);
    const member = await sql<{ name: string }>`select name from centre_member where user_id = ${context.userId}`;
    await sql`
      insert into login_log (id, user_id, name, role, device, place, ip, screen)
      values (${crypto.randomUUID()}, ${context.userId}, ${member[0]?.name || "Account"}, ${role}, ${device}, ${place}, ${ip}, ${data.screen})
    `;
    return { ok: true };
  });

export const loginLog = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((date: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Pick a date.");
    return date;
  })
  .handler(async ({ context, data: date }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureLoginTable(sql);
    const rows = await sql<{ name: string; role: string; at: string; device: string; place: string; ip: string; screen: string }>`
      select name, role, at::text as at, device, place, ip, screen from login_log
      where (at at time zone 'Asia/Kolkata')::date = ${date}::date
      order by at desc
    `;
    return rows.map((row) => ({
      name: row.name,
      role: row.role === "admin" ? "Admin" : row.role === "closer" ? "Closing" : "Staff",
      at: row.at,
      device: row.device || "",
      place: row.place || "",
      ip: row.ip || "",
      screen: row.screen || "",
    }));
  });

async function rollCounterDay(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, date: string) {
  const current = await sql<{ data: LedgerData | string; touches: Record<string, string> | string }>`
    select data, touches from centre_book where id = 'centre' for update
  `;
  const row = readRow(current[0]);
  if (!row) return;
  const synced = await resyncCounterSplits(sql, row.data, date);
  const touches = { ...row.touches, [`day:${date}`]: new Date().toISOString() };
  await writeBook(sql, synced.book, touches);
}

function normStaffName(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

async function personalCreditHold(
  sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>,
  from?: string,
  to?: string,
): Promise<Map<string, { personalService: number; personalDepartment: number }>> {
  const credits = from && to
    ? await sql<{ taken_on: string; credit_id: string; amount: number }>`
        select taken_on::text as taken_on, id as credit_id, amount
        from customer_move
        where kind = 'credit' and taken_on >= ${from} and taken_on <= ${to}
      `
    : await sql<{ taken_on: string; credit_id: string; amount: number }>`
        select taken_on::text as taken_on, id as credit_id, amount
        from customer_move
        where kind = 'credit'
      `;
  const charges = from && to
    ? await sql<{ credit_id: string; amount: number }>`
        select credit_move_id as credit_id, amount
        from service_entry
        where credit_move_id is not null and taken_on >= ${from} and taken_on <= ${to}
      `
    : await sql<{ credit_id: string; amount: number }>`
        select credit_move_id as credit_id, amount
        from service_entry
        where credit_move_id is not null
      `;
  const repayments = from && to
    ? await sql<{ taken_on: string; credit_id: string; amount: number }>`
        select taken_on::text as taken_on, credit_id, amount
        from customer_move
        where kind = 'debit' and personal_gpay and credit_id is not null and taken_on >= ${from} and taken_on <= ${to}
      `
    : await sql<{ taken_on: string; credit_id: string; amount: number }>`
        select taken_on::text as taken_on, credit_id, amount
        from customer_move
        where kind = 'debit' and personal_gpay and credit_id is not null
      `;
  const serviceByCredit = new Map<string, number>();
  for (const row of charges) serviceByCredit.set(row.credit_id, (serviceByCredit.get(row.credit_id) ?? 0) + (Number(row.amount) || 0));
  const byDate = new Map<string, { credits: { creditId: string; amount: number; serviceCharge: number }[]; repayments: { creditId: string; amount: number; personalGpay: boolean }[] }>();
  const bucket = (date: string) => byDate.get(date) ?? { credits: [], repayments: [] };
  for (const row of credits) {
    const date = String(row.taken_on).slice(0, 10);
    const next = bucket(date);
    next.credits.push({ creditId: row.credit_id, amount: Number(row.amount) || 0, serviceCharge: serviceByCredit.get(row.credit_id) ?? 0 });
    byDate.set(date, next);
  }
  for (const row of repayments) {
    const date = String(row.taken_on).slice(0, 10);
    const next = bucket(date);
    next.repayments.push({ creditId: row.credit_id, amount: Number(row.amount) || 0, personalGpay: true });
    byDate.set(date, next);
  }
  return new Map([...byDate.entries()].map(([date, item]) => [date, personalCreditAdjustments(item.credits, item.repayments)]));
}

async function resyncCounterSplits(
  sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>,
  book: LedgerData,
  onlyDate?: string,
): Promise<{ book: LedgerData; dates: string[] }> {
  await ensureServiceTable(sql);
  const rows = onlyDate
    ? await sql<{ taken_on: string; staff_name: string; amount: number }>`
        select taken_on::text as taken_on, staff_name, coalesce(sum(amount), 0)::int as amount
        from service_entry where taken_on = ${onlyDate} group by taken_on, staff_name
      `
    : await sql<{ taken_on: string; staff_name: string; amount: number }>`
        select taken_on::text as taken_on, staff_name, coalesce(sum(amount), 0)::int as amount
        from service_entry group by taken_on, staff_name
      `;
  const gpayRows = onlyDate
    ? await sql<{ taken_on: string; amount: number; department: number }>`
        select taken_on::text as taken_on, coalesce(sum(amount), 0)::int as amount, coalesce(sum(department), 0)::int as department
        from service_entry where personal_gpay and taken_on = ${onlyDate} group by taken_on
      `
    : await sql<{ taken_on: string; amount: number; department: number }>`
        select taken_on::text as taken_on, coalesce(sum(amount), 0)::int as amount, coalesce(sum(department), 0)::int as department
        from service_entry where personal_gpay group by taken_on
      `;
  const gpayByDate = new Map(gpayRows.map((entry) => [String(entry.taken_on).slice(0, 10), Number(entry.amount) || 0]));
  const bankRows = onlyDate
    ? await sql<{ taken_on: string; amount: number }>`
        select taken_on::text as taken_on, coalesce(sum(bank_department), 0)::int as amount
        from service_entry where taken_on = ${onlyDate} group by taken_on
      `
    : await sql<{ taken_on: string; amount: number }>`
        select taken_on::text as taken_on, coalesce(sum(bank_department), 0)::int as amount
        from service_entry group by taken_on
      `;
  const bankByDate = new Map(bankRows.map((entry) => [String(entry.taken_on).slice(0, 10), Number(entry.amount) || 0]));
  const hold = await personalCreditHold(sql, onlyDate, onlyDate);
  if (!onlyDate && rows.length === 0) return { book, dates: [] };
  const departmentByDate = new Map(gpayRows.map((entry) => [String(entry.taken_on).slice(0, 10), Number(entry.department) || 0]));
  const byDate = new Map<string, { amount: number; splits: Record<string, number>; personalGpay: number; departmentGpay: number; bankDepartment: number }>();
  for (const entry of rows) {
    const date = String(entry.taken_on).slice(0, 10);
    const bucket = byDate.get(date) ?? { amount: 0, splits: {}, personalGpay: gpayByDate.get(date) ?? 0, departmentGpay: departmentByDate.get(date) ?? 0, bankDepartment: bankByDate.get(date) ?? 0 };
    const value = Number(entry.amount) || 0;
    bucket.amount += value;
    const employee = (book.employees ?? []).find((person) => normStaffName(person.name) === normStaffName(entry.staff_name));
    if (employee && value > 0) bucket.splits[employee.id] = (bucket.splits[employee.id] ?? 0) + value;
    byDate.set(date, bucket);
  }
  for (const [date, bucket] of byDate) {
    const extra = hold.get(date);
    if (!extra) continue;
    bucket.personalGpay += extra.personalService;
    bucket.departmentGpay += extra.personalDepartment;
  }
  if (onlyDate) {
    const fresh = byDate.get(onlyDate);
    const previous = (book.days ?? []).filter((day) => day.date === onlyDate);
    const days = (book.days ?? []).filter((day) => day.date !== onlyDate);
    if (fresh && fresh.amount > 0) {
      days.push({
        date: onlyDate,
        amount: fresh.amount,
        note: "Entered on the counter",
        splits: fresh.splits,
        personalGpay: fresh.personalGpay,
        departmentGpay: fresh.departmentGpay,
        bankDepartment: fresh.bankDepartment,
      });
    } else {
      for (const day of previous) {
        if (day.note.startsWith("Entered on the counter")) continue;
        days.push({ ...day, personalGpay: fresh?.personalGpay ?? day.personalGpay, departmentGpay: fresh?.departmentGpay ?? day.departmentGpay, bankDepartment: fresh?.bankDepartment ?? day.bankDepartment });
      }
    }
    days.sort((a, b) => (a.date < b.date ? -1 : 1));
    let next: LedgerData = { ...book, days };
    if (onlyDate < indiaToday()) next = applyImportedLeave(next, onlyDate);
    return { book: next, dates: [onlyDate] };
  }
  const seen = new Set<string>();
  let days = (book.days ?? []).flatMap((day) => {
    const fresh = byDate.get(day.date);
    if (!fresh) return day.note.startsWith("Entered on the counter") ? [] : [day];
    seen.add(day.date);
    if (!day.note.startsWith("Entered on the counter")) {
      if (fresh.amount <= 0) return [{ ...day, personalGpay: fresh.personalGpay, departmentGpay: fresh.departmentGpay, bankDepartment: fresh.bankDepartment }];
      return [{ ...day, amount: fresh.amount, note: "Entered on the counter", splits: fresh.splits, personalGpay: fresh.personalGpay, departmentGpay: fresh.departmentGpay, bankDepartment: fresh.bankDepartment }];
    }
    if (fresh.amount <= 0) return [];
    return [{ ...day, amount: fresh.amount, splits: fresh.splits, personalGpay: fresh.personalGpay, departmentGpay: fresh.departmentGpay, bankDepartment: fresh.bankDepartment }];
  });
  for (const [date, fresh] of byDate) {
    if (seen.has(date) || fresh.amount <= 0) continue;
    days.push({ date, amount: fresh.amount, note: "Entered on the counter", splits: fresh.splits, personalGpay: fresh.personalGpay, departmentGpay: fresh.departmentGpay, bankDepartment: fresh.bankDepartment });
  }
  const uniqueDays = new Map<string, CollectionDay>();
  for (const day of days) uniqueDays.set(day.date, day);
  days = [...uniqueDays.values()];
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  let next: LedgerData = { ...book, days };
  const today = indiaToday();
  for (const date of byDate.keys()) {
    if (date < today) next = applyImportedLeave(next, date);
  }
  return { book: next, dates: [...byDate.keys()] };
}

function indiaToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

let serviceTableReady = false;

async function ensureServiceTable(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  if (serviceTableReady) return;
  await sql.query(
    `create table if not exists service_entry (
      id text primary key,
      taken_on date not null,
      user_id text not null,
      staff_name text not null,
      service text not null,
      customer text not null,
      mobile text not null,
      amount integer not null,
      created_at timestamptz not null default now()
    )`,
  );
  await sql.query(`alter table service_entry add column if not exists personal_gpay boolean not null default false`);
  await sql.query(`alter table service_entry add column if not exists department integer not null default 0`);
  await sql.query(`alter table service_entry add column if not exists bank_department integer not null default 0`);
  await sql.query(`alter table service_entry add column if not exists pay_mode text not null default ''`);
  await sql.query(`alter table service_entry add column if not exists cash_part integer`);
  await sql.query(`alter table service_entry add column if not exists credit_move_id text`);
  await sql.query(`create index if not exists service_entry_taken_on on service_entry (taken_on)`);
  serviceTableReady = true;
}

export const saveSharedBook = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: SharedBook) => input)
  .handler(async ({ context, data }) => {
    await requireAdmin(context.userId);
    if (!data?.book || !Array.isArray(data.book.cashCloses)) throw new Error("Book is incomplete.");
    const saved = await withTransaction(async (sql) => {
      const current = await sql<{ data: LedgerData | string; touches: Record<string, string> | string }>`
        select data, touches from centre_book where id = 'centre' for update
      `;
      const merged = mergeBook(readRow(current[0]), data);
      const synced = await resyncCounterSplits(sql, merged.book);
      const now = new Date().toISOString();
      const touches = { ...merged.touches };
      for (const date of synced.dates) touches[`day:${date}`] = now;
      await writeBook(sql, synced.book, touches);
      await ensureAdvanceTable(sql);
      await stampAdvanceHeld(sql);
      const fresh = await sql<{ data: LedgerData | string; touches: Record<string, string> | string }>`
        select data, touches from centre_book where id = 'centre'
      `;
      const savedRow = readRow(fresh[0]);
      return { book: savedRow?.data ?? synced.book, touches: savedRow?.touches ?? touches };
    });
    try {
      const { getSql } = await import("@/lib/db");
      const sql = await getSql();
      await keepDailyBackup(sql, saved.book);
    } catch {
      // A backup problem must not lock the book.
    }
    return saved;
  });

export const saveSharedClose = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { date: string; close: CashClose | null }) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("Pick a date.");
    return { date: input.date, close: input.close };
  })
  .handler(async ({ context, data }) => {
    const role = await requireClose(context.userId);
    const saved = await withTransaction(async (sql) => {
      const current = await sql<{ data: LedgerData | string; touches: Record<string, string> | string }>`
        select data, touches from centre_book where id = 'centre' for update
      `;
      const row = readRow(current[0]);
      if (!row) throw new Error("The admin has to sign in once before a closing can be saved.");
      const existing = (row.data.cashCloses ?? []).find((item) => item.date === data.date);
      if (role === "closer" && existing?.accepted) throw new Error("This closing is accepted.");
      const touches = { ...(row.touches ?? {}) };
      const closes = (row.data.cashCloses ?? []).filter((item) => item.date !== data.date);
      if (data.close) {
        const sent = role === "closer" ? { ...data.close, accepted: false, profitTaken: existing?.profitTaken ?? 0, profitNote: existing?.profitNote ?? "", transfers: existing?.transfers ?? [], cashIn: existing?.cashIn ?? 0, cashInNote: existing?.cashInNote ?? "", cashIns: existing?.cashIns ?? [] } : data.close;
        const transfers = (sent.transfers ?? [])
          .map((item) => ({ amount: Math.round(Number(item.amount) || 0), note: (item.note ?? "").trim().slice(0, 80) }))
          .filter((item) => item.amount > 0);
        const profitTaken = transfers.length > 0 ? transfers.reduce((sum, item) => sum + item.amount, 0) : Math.round(Number(sent.profitTaken) || 0);
        const cashIn = Math.round(Number(sent.cashIn) || 0);
        closes.push({
          ...sent,
          date: data.date,
          countedBy: (sent.countedBy ?? "").trim().slice(0, 80),
          accepted: role === "closer" ? false : Boolean(sent.accepted),
          draft: role === "admin" && Boolean(sent.draft) && !sent.accepted,
          profitTaken: Number.isFinite(profitTaken) && profitTaken > 0 ? Math.min(profitTaken, 10000000) : 0,
          profitNote: (sent.profitNote ?? "").trim().slice(0, 80),
          transfers,
          cashIn: Number.isFinite(cashIn) && cashIn > 0 ? Math.min(cashIn, 10000000) : 0,
          cashInNote: (sent.cashInNote ?? "").trim().slice(0, 80),
        });
      }
      closes.sort((a, b) => (a.date < b.date ? -1 : 1));
      touches[data.date] = new Date().toISOString();
      await ensureCustomerTable(sql);
      const position = await positionAsOf(sql, data.date);
      const stamped = closes.map((item) =>
        item.date === data.date ? { ...item, creditGiven: position.given, creditPaid: position.paid, credits: position.unpaid } : item,
      );
      const book = { ...row.data, cashCloses: stamped };
      await writeBook(sql, book, touches);
      await ensureAdvanceTable(sql);
      await stampAdvanceHeld(sql);
      const fresh = await sql<{ data: LedgerData | string; touches: Record<string, string> | string }>`
        select data, touches from centre_book where id = 'centre'
      `;
      const savedRow = readRow(fresh[0]);
      return { book: savedRow?.data ?? book, touches: savedRow?.touches ?? touches };
    });
    try {
      const { getSql } = await import("@/lib/db");
      const sql = await getSql();
      await keepDailyBackup(sql, saved.book);
    } catch {
      // A backup problem must not lock the book.
    }
    return saved;
  });

export const saveSharedDay = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { date: string; day: CollectionDay | null }) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("Pick a date.");
    if (input.day && input.day.date !== input.date) throw new Error("The file can be saved only for this day.");
    return { date: input.date, day: input.day };
  })
  .handler(async ({ context, data }) => {
    await requireAdmin(context.userId);
    const saved = await withTransaction(async (sql) => {
      const current = await sql<{ data: LedgerData | string; touches: Record<string, string> | string }>`
        select data, touches from centre_book where id = 'centre' for update
      `;
      const row = readRow(current[0]);
      if (!row) throw new Error("The admin has to sign in once before a day can be saved.");
      const touches = { ...(row.touches ?? {}) };
      const days = (row.data.days ?? []).filter((item) => item.date !== data.date);
      if (data.day && data.day.amount > 0) days.push({ ...data.day, date: data.date });
      days.sort((a, b) => (a.date < b.date ? -1 : 1));
      touches[`day:${data.date}`] = new Date().toISOString();
      const book = applyImportedLeave({ ...row.data, days }, data.date);
      await writeBook(sql, book, touches);
      return { book, touches } satisfies SharedBook;
    });
    try {
      const { getSql } = await import("@/lib/db");
      const sql = await getSql();
      await keepDailyBackup(sql, saved.book);
    } catch {
      // A backup problem must not lock the book.
    }
    return saved;
  });

export const exportCentreArchive = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const rows = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
    const stored = rows[0] ? asJson(rows[0].data) : null;
    if (!stored?.centreName) throw new Error("The centre book is not there.");
    const fromTable = (await readPayouts(sql, context.userId)).map(({ mine: _mine, ...item }) => item);
    const payouts = fromTable.length > 0 ? fromTable : (stored.payouts ?? []);
    const records = await readArchiveRecords(sql);
    return {
      kind: "akshaya-thrikkadeeri-book" as const,
      version: 2 as const,
      book: { ...stored, payouts },
      ...records,
    };
  });

export const importCentreArchive = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => input)
  .handler(async ({ context, data }) => {
    await requireAdmin(context.userId);
    const file = (data ?? {}) as { book?: unknown; services?: unknown; credits?: unknown; advances?: unknown; diary?: unknown };
    const book = archiveBook(file.book ?? data);
    if (!book) throw new Error("That file is not a centre book.");
    assertRestoreLists({ services: file.services, credits: file.credits, advances: file.advances, diary: file.diary, payouts: book.payouts });
    const saved = await withTransaction(async (sql) => {
      await ensureServiceTable(sql);
      await ensureCustomerTable(sql);
      await ensureAdvanceTable(sql);
      await ensurePayoutTable(sql);
      await ensureDiaryTable(sql);
      if (Array.isArray(file.services)) await replaceServices(sql, file.services, context.userId);
      if (Array.isArray(file.credits)) await replaceCredits(sql, file.credits, context.userId);
      if (Array.isArray(file.advances)) await replaceAdvances(sql, file.advances, context.userId);
      if (Array.isArray(file.diary)) await replaceDiary(sql, file.diary, context.userId);
      if (Array.isArray(book.payouts)) await replacePayouts(sql, book.payouts, context.userId);
      const synced = await resyncCounterSplits(sql, book);
      const now = new Date().toISOString();
      const touches: Record<string, string> = {};
      for (const close of synced.book.cashCloses ?? []) touches[close.date] = now;
      for (const day of synced.book.days ?? []) touches[`day:${day.date}`] = now;
      const payouts = synced.book.payouts ?? [];
      await writeBook(sql, synced.book, touches);
      return { ...synced.book, payouts };
    });
    return { book: saved, touches: {} } satisfies SharedBook;
  });

export const listBackups = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureBackupTable(sql);
    let note = "";
    try {
      await keepDailyBackup(sql);
    } catch (error) {
      note = error instanceof Error ? error.message : "Today's copy was not saved.";
    }
    const rows = await sql<{ id: string; takenOn: string }>`
      select id, to_char(taken_on, 'YYYY-MM-DD') as "takenOn" from centre_backup order by taken_on desc limit 3
    `;
    return {
      copies: rows.map((row) => {
        const record = row as { id?: string; takenOn?: string; takenon?: string };
        const takenOn = String(record.takenOn || record.takenon || record.id || "").slice(0, 10);
        return { id: String(record.id || takenOn), takenOn };
      }),
      note,
    };
  });

export const backupHealth = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureBackupTable(sql);
    const rows = await sql<{ id: string; takenOn: string; createdAt: string; data: unknown }>`
      select id, taken_on::text as "takenOn", created_at::text as "createdAt", data
      from centre_backup order by taken_on desc, created_at desc limit 1
    `;
    const row = rows[0];
    if (!row) return { present: false as const };
    const data = asJson(row.data) as { version?: unknown; book?: unknown; services?: unknown; credits?: unknown; advances?: unknown; diary?: unknown } | null;
    const parts = {
      book: Boolean(data?.book && typeof data.book === "object"),
      services: Array.isArray(data?.services),
      credits: Array.isArray(data?.credits),
      advances: Array.isArray(data?.advances),
      diary: Array.isArray(data?.diary),
    };
    return {
      present: true as const,
      takenOn: String(row.takenOn || row.id || "").slice(0, 10),
      createdAt: String(row.createdAt || ""),
      version: Number(data?.version) || null,
      parts,
    };
  });

export const restoreBackup = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: string) => id.trim())
  .handler(async ({ context, data: id }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureBackupTable(sql);
    const rows = await sql<{ data: LedgerData | string }>`select data from centre_backup where id = ${id}`;
    const stored = rows[0] ? asJson(rows[0].data) : null;
    const wrapped = archiveFile(stored);
    const book = archiveBook(wrapped?.book ?? stored);
    if (!book) throw new Error("That copy is not there.");
    assertRestoreLists({
      services: wrapped?.services,
      credits: wrapped?.credits,
      advances: wrapped?.advances,
      diary: wrapped?.diary,
      payouts: book.payouts,
    });
    const saved = await withTransaction(async (sql) => {
      await ensureServiceTable(sql);
      await ensureCustomerTable(sql);
      await ensureAdvanceTable(sql);
      await ensurePayoutTable(sql);
      await ensureDiaryTable(sql);
      if (wrapped) {
        if (Array.isArray(wrapped.services)) await replaceServices(sql, wrapped.services, context.userId);
        if (Array.isArray(wrapped.credits)) await replaceCredits(sql, wrapped.credits, context.userId);
        if (Array.isArray(wrapped.advances)) await replaceAdvances(sql, wrapped.advances, context.userId);
        if (Array.isArray(wrapped.diary)) await replaceDiary(sql, wrapped.diary, context.userId);
        if (Array.isArray(book.payouts)) await replacePayouts(sql, book.payouts, context.userId);
      }
      const synced = await resyncCounterSplits(sql, book);
      const now = new Date().toISOString();
      const touches: Record<string, string> = {};
      for (const close of synced.book.cashCloses ?? []) touches[close.date] = now;
      for (const day of synced.book.days ?? []) touches[`day:${day.date}`] = now;
      const payouts = synced.book.payouts ?? [];
      await writeBook(sql, synced.book, touches);
      return { ...synced.book, payouts };
    });
    return { book: saved, touches: {} } satisfies SharedBook;
  });

async function backupOnceToday(
  sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>,
  book?: LedgerData,
) {
  await ensureBackupTable(sql);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const existing = await sql<{ id: string }>`select id from centre_backup where id = ${day} limit 1`;
  if (existing.length > 0) return;
  await keepDailyBackup(sql, book);
}

async function keepDailyBackup(
  sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>,
  _book?: LedgerData,
) {
  await ensureBackupTable(sql);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  let copy: FullCopy;
  try {
    copy = await readFullCopy();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Today's copy was not saved.";
    console.error("[backup] copy not saved. The previous copy is unchanged.", message);
    throw new Error(message);
  }
  await sql.query(
    `insert into centre_backup (id, taken_on, data)
     values ($1::text, $2::date, $3::jsonb)
     on conflict (id) do update set data = excluded.data, created_at = now()`,
    [day, day, JSON.stringify(fullCopyPayload(copy))],
  );
  await sql.query(`delete from centre_backup where taken_on < ($1::date - interval '2 days')`, [day]);
  await trimStoredRows(sql);
}

type FullCopy = {
  book: LedgerData;
  services: unknown[];
  credits: unknown[];
  advances: unknown[];
  diary: unknown[];
};

function fullCopyPayload(copy: FullCopy) {
  if (!copy.book?.centreName) throw new Error("The centre book is not there.");
  if (!Array.isArray(copy.services) || !Array.isArray(copy.credits) || !Array.isArray(copy.advances) || !Array.isArray(copy.diary)) {
    throw new Error("A counter table did not load.");
  }
  return {
    kind: "akshaya-thrikkadeeri-book",
    version: 3,
    book: copy.book,
    services: copy.services,
    credits: copy.credits,
    advances: copy.advances,
    diary: copy.diary,
  };
}

async function readFullCopy(): Promise<FullCopy> {
  return withTransaction(async (sql) => {
    await sql.query(`set transaction isolation level repeatable read`);
    const rows = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
    const book = rows[0] ? asJson(rows[0].data) : null;
    if (!book?.centreName) throw new Error("The centre book is not there.");
    const records = await readArchiveRecords(sql);
    const copy = { book, services: records.services, credits: records.credits, advances: records.advances, diary: records.diary };
    fullCopyPayload(copy);
    return copy;
  });
}

async function trimStoredRows(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  await ensureLoginTable(sql);
  await sql.query(`delete from login_log where at < now() - interval '30 days'`);
  await sql.query(`delete from "session" where "expiresAt" < now() - interval '1 day'`).catch(() => undefined);
  await sql.query(`delete from "verification" where "expiresAt" < now() - interval '1 day'`).catch(() => undefined);
}

const ARCHIVE_PAGE = 400;

export const exportArchiveSlice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { section?: string; offset?: number }) => {
    const section = String(input?.section ?? "");
    if (!["book", "services", "credits", "advances", "diary"].includes(section)) throw new Error("That part of the book was not recognised.");
    const offset = Math.max(0, Math.floor(Number(input?.offset) || 0));
    return { section, offset };
  })
  .handler(async ({ context, data }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    if (data.section === "book") {
      const rows = await sql<{ data: LedgerData | string }>`select data from centre_book where id = 'centre'`;
      const stored = rows[0] ? asJson(rows[0].data) : null;
      if (!stored?.centreName) throw new Error("The centre book is not there.");
      const fromTable = (await readPayouts(sql, context.userId)).map(({ mine: _mine, ...item }) => item);
      return {
        book: { ...stored, payouts: fromTable.length > 0 ? fromTable : (stored.payouts ?? []) },
        rows: [] as Array<Record<string, string | number | boolean | null>>,
        done: true,
      };
    }
    const records = await readArchiveRecords(sql);
    const all = data.section === "services" ? records.services : data.section === "credits" ? records.credits : data.section === "advances" ? records.advances : records.diary;
    const rows = all.slice(data.offset, data.offset + ARCHIVE_PAGE);
    return {
      book: null,
      rows: JSON.parse(JSON.stringify(rows)) as Array<Record<string, string | number | boolean | null>>,
      done: data.offset + rows.length >= all.length,
    };
  });

export const importArchivePart = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: { section?: string; first?: boolean; rows?: unknown[]; book?: unknown }) => {
    const section = String(input?.section ?? "");
    if (!["services", "credits", "advances", "diary", "book"].includes(section)) throw new Error("That part of the file was not recognised.");
    return {
      section,
      first: Boolean(input?.first),
      rows: Array.isArray(input?.rows) ? input.rows.slice(0, ARCHIVE_PAGE) : [],
      book: input?.book,
    };
  })
  .handler(async ({ context, data }) => {
    await requireAdmin(context.userId);
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await ensureServiceTable(sql);
    await ensureCustomerTable(sql);
    await ensureAdvanceTable(sql);
    await ensurePayoutTable(sql);
    await ensureDiaryTable(sql);
    if (data.section === "services") await replaceServices(sql, data.rows, context.userId, data.first);
    if (data.section === "credits") await replaceCredits(sql, data.rows, context.userId, data.first);
    if (data.section === "advances") await replaceAdvances(sql, data.rows, context.userId, data.first);
    if (data.section === "diary") await replaceDiary(sql, data.rows, context.userId, data.first);
    if (data.section !== "book") return { ok: true, book: null };
    const book = archiveBook(data.book);
    if (!book) throw new Error("That file is not a centre book.");
    const saved = await withTransaction(async (sql) => {
      if (Array.isArray(book.payouts)) await replacePayouts(sql, book.payouts, context.userId);
      const synced = await resyncCounterSplits(sql, book);
      const now = new Date().toISOString();
      const touches: Record<string, string> = {};
      for (const close of synced.book.cashCloses ?? []) touches[close.date] = now;
      for (const day of synced.book.days ?? []) touches[`day:${day.date}`] = now;
      const payouts = synced.book.payouts ?? [];
      await writeBook(sql, synced.book, touches);
      return { ...synced.book, payouts };
    });
    return { ok: true, book: saved };
  });

type SqlClient = Awaited<ReturnType<typeof import("@/lib/db").getSql>>;

function clip(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

function isoDay(value: unknown): string {
  const text = String(value ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : "";
}

function rupees(value: unknown): number {
  const amount = Math.round(Number(value));
  if (!Number.isFinite(amount) || amount < 0 || amount > 10000000) return 0;
  return amount;
}

function archiveBook(value: unknown): LedgerData | null {
  if (!value || typeof value !== "object") return null;
  const book = value as Partial<LedgerData>;
  if (typeof book.centreName !== "string" || !Array.isArray(book.employees) || !Array.isArray(book.days)) return null;
  return {
    centreName: book.centreName,
    deductLwp: book.deductLwp !== false,
    sample: false,
    sampleBanner: false,
    employees: book.employees,
    days: book.days,
    categories: withCategories(book.categories),
    expenses: book.expenses && typeof book.expenses === "object" ? book.expenses : {},
    leaves: Array.isArray(book.leaves) ? book.leaves : [],
    holidays: Array.isArray(book.holidays) ? book.holidays : [],
    perfOverrides: Array.isArray(book.perfOverrides) ? book.perfOverrides : [],
    lyOverrides: book.lyOverrides ?? {},
    cashCloses: Array.isArray(book.cashCloses) ? book.cashCloses : [],
    payouts: Array.isArray(book.payouts) ? book.payouts : [],
    salaryPaid: Array.isArray(book.salaryPaid) ? book.salaryPaid : [],
    expenseLines: Array.isArray(book.expenseLines) ? book.expenseLines : [],
  };
}

function archiveFile(value: unknown): { book: unknown; services?: unknown; credits?: unknown; advances?: unknown; diary?: unknown } | null {
  if (!value || typeof value !== "object" || !("book" in value)) return null;
  const file = value as { book?: unknown; services?: unknown; credits?: unknown; advances?: unknown; diary?: unknown };
  if (!file.book || typeof file.book !== "object") return null;
  return file as { book: unknown; services?: unknown; credits?: unknown; advances?: unknown; diary?: unknown };
}

async function readArchiveRecords(sql: SqlClient) {
  await ensureServiceTable(sql);
  await ensureCustomerTable(sql);
  await ensureAdvanceTable(sql);
  await ensureDiaryTable(sql);
  const services = await sql<{
    id: string;
    taken_on: string;
    user_id: string;
    staff_name: string;
    service: string;
    customer: string;
    mobile: string;
    amount: number;
    personal_gpay: boolean;
    department: number;
    bank_department: number;
    pay_mode: string;
    cash_part: number | null;
    credit_move_id: string | null;
  }>`select id, taken_on::text as taken_on, user_id, staff_name, service, customer, mobile, amount, personal_gpay, department, bank_department, pay_mode, cash_part, credit_move_id from service_entry order by created_at`;
  const credits = await sql<{
    id: string;
    taken_on: string;
    user_id: string;
    staff_name: string;
    customer: string;
    mobile: string;
    kind: string;
    amount: number;
    source_date: string | null;
    credit_id: string | null;
    personal_gpay: boolean | null;
  }>`select id, taken_on::text as taken_on, user_id, staff_name, customer, mobile, kind, amount, source_date, credit_id, personal_gpay from customer_move order by created_at`;
  const advances = await sql<{
    id: string;
    taken_on: string;
    user_id: string;
    staff_name: string;
    customer: string;
    mobile: string;
    service: string;
    amount: number;
    used_on: string | null;
    used_entry_id: string | null;
    refunded_on: string | null;
    refund_note: string | null;
    refund_staff: string | null;
  }>`select id, taken_on::text as taken_on, user_id, staff_name, customer, mobile, service, amount, used_on::text as used_on, used_entry_id, refunded_on::text as refunded_on, refund_note, refund_staff from customer_advance order by created_at`;
  const diary = await sql<{
    id: string;
    for_date: string;
    note: string;
    customer: string;
    mobile: string;
    user_id: string;
    staff_name: string;
    done_at: string | null;
  }>`select id, for_date::text as for_date, note, customer, mobile, user_id, staff_name, done_at::text as done_at from centre_diary order by created_at`;
  return {
    services: services.map((row) => ({
      id: row.id,
      date: String(row.taken_on).slice(0, 10),
      userId: row.user_id,
      staff: row.staff_name,
      service: row.service,
      customer: row.customer,
      mobile: row.mobile,
      amount: Number(row.amount) || 0,
      personalGpay: Boolean(row.personal_gpay),
      department: Number(row.department) || 0,
      bankDepartment: Number(row.bank_department) || 0,
      payMode: row.pay_mode === "gpay" || row.pay_mode === "mixed" || row.pay_mode === "cash" || row.pay_mode === "credit" || row.pay_mode === "advance" ? row.pay_mode : "",
      cashPart: row.cash_part == null ? null : Number(row.cash_part),
      creditMoveId: row.credit_move_id || "",
    })),
    credits: credits.map((row) => ({
      id: row.id,
      date: String(row.taken_on).slice(0, 10),
      userId: row.user_id,
      staff: row.staff_name,
      customer: row.customer,
      mobile: row.mobile,
      kind: row.kind === "debit" ? "debit" : row.kind === "writeoff" ? "writeoff" : "credit",
      amount: Number(row.amount) || 0,
      sourceDate: row.source_date ? String(row.source_date).slice(0, 10) : "",
      creditId: row.credit_id || "",
      personalGpay: Boolean(row.personal_gpay),
    })),
    advances: advances.map((row) => ({
      id: row.id,
      date: String(row.taken_on).slice(0, 10),
      userId: row.user_id,
      staff: row.staff_name,
      customer: row.customer,
      mobile: row.mobile,
      service: row.service,
      amount: Number(row.amount) || 0,
      usedOn: row.used_on ? String(row.used_on).slice(0, 10) : "",
      usedEntryId: row.used_entry_id || "",
      refundedOn: row.refunded_on ? String(row.refunded_on).slice(0, 10) : "",
      refundNote: row.refund_note || "",
      refundStaff: row.refund_staff || "",
    })),
    diary: diary.map((row) => ({
      id: row.id,
      date: String(row.for_date).slice(0, 10),
      note: row.note,
      customer: row.customer,
      mobile: row.mobile,
      userId: row.user_id,
      staff: row.staff_name,
      done: Boolean(row.done_at),
    })),
  };
}

async function replaceServices(sql: SqlClient, rows: unknown[], fallbackUser: string, wipe = true) {
  refuseOversized("services", rows);
  if (wipe) await sql`delete from service_entry`;
  for (const item of rows.slice(0, 20000)) {
    const row = item as Record<string, unknown>;
    const id = clip(row.id, 80);
    const date = isoDay(row.date);
    const amount = rupees(row.amount);
    if (!id || !date || amount <= 0) continue;
    const mode = row.payMode === "gpay" || row.payMode === "mixed" || row.payMode === "cash" || row.payMode === "credit" || row.payMode === "advance" ? row.payMode : "";
    const cashPart = row.cashPart == null || row.cashPart === "" ? null : rupees(row.cashPart);
    await sql`insert into service_entry (id, taken_on, user_id, staff_name, service, customer, mobile, amount, personal_gpay, department, bank_department, pay_mode, cash_part, credit_move_id)
      values (${id}, ${date}, ${clip(row.userId, 80) || fallbackUser}, ${clip(row.staff, 80) || "Staff"}, ${clip(row.service, 60)}, ${clip(row.customer, 80)}, ${clip(row.mobile, 15)}, ${amount}, ${Boolean(row.personalGpay)}, ${rupees(row.department)}, ${rupees(row.bankDepartment)}, ${mode}, ${cashPart}, ${clip(row.creditMoveId, 80) || null})
      on conflict (id) do nothing`;
  }
}

async function replaceCredits(sql: SqlClient, rows: unknown[], fallbackUser: string, wipe = true) {
  refuseOversized("credits", rows);
  if (wipe) await sql`delete from customer_move`;
  for (const item of rows.slice(0, 20000)) {
    const row = item as Record<string, unknown>;
    const id = clip(row.id, 80);
    const date = isoDay(row.date);
    const amount = rupees(row.amount);
    if (!id || !date || amount <= 0) continue;
    const kind = row.kind === "debit" ? "debit" : row.kind === "writeoff" ? "writeoff" : "credit";
    const sourceDate = isoDay(row.sourceDate);
    const creditId = clip(row.creditId, 80);
    const personalGpay = row.personalGpay === true || row.destination === "personal";
    await sql`insert into customer_move (id, taken_on, user_id, staff_name, customer, mobile, kind, amount, source_date, credit_id, personal_gpay)
      values (${id}, ${date}, ${clip(row.userId, 80) || fallbackUser}, ${clip(row.staff, 80) || "Staff"}, ${clip(row.customer, 80)}, ${clip(row.mobile, 15)}, ${kind}, ${amount}, ${sourceDate || null}, ${creditId || null}, ${personalGpay})
      on conflict (id) do nothing`;
  }
}

async function replaceAdvances(sql: SqlClient, rows: unknown[], fallbackUser: string, wipe = true) {
  refuseOversized("advances", rows);
  if (wipe) await sql`delete from customer_advance`;
  for (const item of rows.slice(0, 20000)) {
    const row = item as Record<string, unknown>;
    const id = clip(row.id, 80);
    const date = isoDay(row.date);
    const amount = rupees(row.amount);
    if (!id || !date || amount <= 0) continue;
    const usedOn = isoDay(row.usedOn);
    const refundedOn = isoDay(row.refundedOn);
    await sql`insert into customer_advance (id, taken_on, user_id, staff_name, customer, mobile, service, amount, used_on, used_entry_id, refunded_on, refund_note, refund_staff)
      values (${id}, ${date}, ${clip(row.userId, 80) || fallbackUser}, ${clip(row.staff, 80) || "Staff"}, ${clip(row.customer, 80)}, ${clip(row.mobile, 15)}, ${clip(row.service, 80)}, ${amount}, ${usedOn || null}, ${clip(row.usedEntryId, 80) || null}, ${refundedOn || null}, ${clip(row.refundNote, 120)}, ${clip(row.refundStaff, 80)})
      on conflict (id) do nothing`;
  }
}

async function replacePayouts(sql: SqlClient, rows: CentrePayout[], fallbackUser: string) {
  refuseOversized("payouts", rows);
  await sql`delete from centre_payout`;
  for (const row of rows.slice(0, 20000)) {
    const date = isoDay(row.date);
    const amount = rupees(row.amount);
    if (!row.id || !date || amount <= 0) continue;
    await sql`insert into centre_payout (id, taken_on, user_id, staff_name, category, amount, note)
      values (${clip(row.id, 80)}, ${date}, ${fallbackUser}, ${clip(row.by, 80) || "Admin"}, ${clip(row.category, 40)}, ${amount}, ${clip(row.note, 80)})
      on conflict (id) do nothing`;
  }
}

async function replaceDiary(sql: SqlClient, rows: unknown[], fallbackUser: string, wipe = true) {
  refuseOversized("diary", rows);
  if (wipe) await sql`delete from centre_diary`;
  for (const item of rows.slice(0, 20000)) {
    const row = item as Record<string, unknown>;
    const id = clip(row.id, 80);
    const date = isoDay(row.date);
    const note = clip(row.note, 500);
    if (!id || !date || !note) continue;
    await sql`insert into centre_diary (id, for_date, note, customer, mobile, user_id, staff_name, done_at)
      values (${id}, ${date}, ${note}, ${clip(row.customer, 80)}, ${clip(row.mobile, 15)}, ${clip(row.userId, 80) || fallbackUser}, ${clip(row.staff, 80) || "Staff"}, ${row.done ? new Date().toISOString() : null})
      on conflict (id) do nothing`;
  }
}

async function ensureBackupTable(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  await sql.query(
    `create table if not exists centre_backup (
      id text primary key,
      taken_on date not null,
      data jsonb not null,
      created_at timestamptz not null default now()
    )`,
  );
}

async function ensureUsernames(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  await sql.query(`alter table "user" add column if not exists username text`);
  await sql.query(`alter table "user" add column if not exists "displayUsername" text`);
  await sql.query(`create unique index if not exists user_username_unique on "user" (username)`);
  await sql.query(
    `update "user" u
     set username = lower(split_part(u.email, '@', 1)),
         "displayUsername" = split_part(u.email, '@', 1)
     where u.username is null
       and not exists (
         select 1 from "user" o where o.username = lower(split_part(u.email, '@', 1))
       )`,
  );
}

function closerView(book: LedgerData): LedgerData {
  const employees = Array.isArray(book.employees) ? book.employees : [];
  return {
    ...book,
    expenses: {},
    perfOverrides: [],
    lyOverrides: {},
    leaves: [],
    employees: employees.map((employee) => ({ ...employee, basic: 0, incentive: 0 })),
    days: Array.isArray(book.days) ? book.days : [],
    cashCloses: Array.isArray(book.cashCloses) ? book.cashCloses : [],
    holidays: Array.isArray(book.holidays) ? book.holidays : [],
  };
}

function staffView(book: LedgerData): LedgerData {
  const employees = Array.isArray(book.employees) ? book.employees : [];
  return {
    ...book,
    cashCloses: [],
    expenses: {},
    payouts: [],
    employees: employees.map((employee) => ({ ...employee, basic: 0, incentive: 0 })),
    days: Array.isArray(book.days) ? book.days : [],
    leaves: Array.isArray(book.leaves) ? book.leaves : [],
    holidays: Array.isArray(book.holidays) ? book.holidays : [],
  };
}

async function ensureMemberRoles(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>) {
  const rows = await sql<{ name: string }>`
    select con.conname as name
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    where rel.relname = 'centre_member' and con.contype = 'c'
  `;
  for (const row of rows) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(row.name)) continue;
    await sql.query(`alter table centre_member drop constraint if exists "${row.name}"`);
  }
  await sql.query(
    `alter table centre_member add constraint centre_member_role_check check (role in ('admin', 'employee', 'closer'))`,
  );
}

async function requireMember(userId: string): Promise<CentreRole> {
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const rows = await sql<{ role: CentreRole }>`select role from centre_member where user_id = ${userId}`;
  const role = rows[0]?.role;
  if (!role) throw new Error("This account is not on the centre book.");
  return role;
}

async function requireAdmin(userId: string): Promise<void> {
  const role = await requireMember(userId);
  if (role !== "admin") throw new Error("Only the admin can do that.");
}

async function requireClose(userId: string): Promise<CentreRole> {
  const role = await requireMember(userId);
  if (role !== "admin" && role !== "closer") throw new Error("Only the closing can do that.");
  return role;
}

function readRow(
  row: { data: LedgerData | string; touches: Record<string, string> | string } | undefined,
): { data: LedgerData; touches: Record<string, string> } | null {
  if (!row) return null;
  return { data: asJson(row.data), touches: asJson(row.touches) ?? {} };
}

function asJson<T>(value: T | string): T {
  if (typeof value !== "string") return value;
  return JSON.parse(value) as T;
}

function mergeBook(
  current: { data: LedgerData; touches: Record<string, string> } | null,
  incoming: SharedBook,
): SharedBook {
  if (!current) return incoming;
  const touches = { ...(current.touches ?? {}) };
  const closes = new Map((current.data.cashCloses ?? []).map((close) => [close.date, close]));
  for (const close of incoming.book.cashCloses ?? []) {
    const serverTouch = touches[close.date] ?? "";
    const clientTouch = incoming.touches?.[close.date] ?? "";
    if (clientTouch >= serverTouch) closes.set(close.date, close);
  }
  for (const date of Object.keys(touches)) {
    const known = incoming.touches?.[date];
    const stillThere = (incoming.book.cashCloses ?? []).some((close) => close.date === date);
    if (known && known >= touches[date] && !stillThere) closes.delete(date);
  }
  for (const [date, touch] of Object.entries(incoming.touches ?? {})) {
    if (touch >= (touches[date] ?? "")) touches[date] = touch;
  }
  const cashCloses = [...closes.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  const days = new Map((incoming.book.days ?? []).map((day) => [day.date, day]));
  const keptDates = new Set<string>();
  for (const day of current.data.days ?? []) {
    const key = `day:${day.date}`;
    if ((touches[key] ?? "") > (incoming.touches?.[key] ?? "")) {
      days.set(day.date, day);
      keptDates.add(day.date);
    }
  }
  for (const key of Object.keys(touches)) {
    if (!key.startsWith("day:")) continue;
    const date = key.slice(4);
    if ((touches[key] ?? "") > (incoming.touches?.[key] ?? "") && !(current.data.days ?? []).some((day) => day.date === date)) {
      days.delete(date);
      keptDates.add(date);
    }
  }
  let leaves = [...(incoming.book.leaves ?? [])];
  if (keptDates.size > 0) {
    leaves = leaves.filter((mark) => !keptDates.has(mark.date));
    for (const mark of current.data.leaves ?? []) {
      if (keptDates.has(mark.date)) leaves.push(mark);
    }
  }
  return {
    book: {
      ...incoming.book,
      cashCloses,
      days: [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
      leaves,
    },
    touches,
  };
}

function applyImportedLeave(book: LedgerData, date: string): LedgerData {
  if (date >= indiaToday()) return book;
  const day = book.days.find(
    (item) => item.date === date && item.amount > 0 && /^(Imported from aewskerala|Entered on the counter)/i.test(item.note),
  );
  const closed = book.holidays.includes(date) || isSunday(date);
  let leaves = book.leaves.filter((mark) => mark.date !== date || mark.code !== "LWP");
  if (!day || closed) return { ...book, leaves };
  for (const employee of book.employees) {
    if (!employee.active) continue;
    const previous = book.leaves.find((mark) => mark.employeeId === employee.id && mark.date === date);
    const worked = (day.splits[employee.id] ?? 0) > 0;
    if (worked) {
      leaves = leaves.filter((mark) => mark.employeeId !== employee.id || mark.date !== date);
      if (previous && previous.code !== "LWP") leaves.push(previous);
      continue;
    }
    if (previous && previous.code !== "LWP") continue;
    leaves = leaves.filter((mark) => mark.employeeId !== employee.id || mark.date !== date);
    leaves.push({ employeeId: employee.id, date, code: "LWP" });
  }
  return { ...book, leaves };
}

async function addBadCredit(
  sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>,
  id: string,
  date: string,
  customer: string,
  amount: number,
) {
  const current = await sql<{ data: LedgerData | string; touches: Record<string, string> | string }>`
    select data, touches from centre_book where id = 'centre' for update
  `;
  const row = readRow(current[0]);
  if (!row) return;
  const line = { id, month: date.slice(0, 7), name: `Bad credit · ${customer}`.slice(0, 80), category: "bad", amount };
  const expenseLines = [...(row.data.expenseLines ?? []).filter((item) => item.id !== id), line];
  await writeBook(sql, { ...row.data, expenseLines }, { ...row.touches, [date]: new Date().toISOString() });
}

async function dropBadCredit(sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>, id: string) {
  const current = await sql<{ data: LedgerData | string; touches: Record<string, string> | string }>`
    select data, touches from centre_book where id = 'centre' for update
  `;
  const row = readRow(current[0]);
  if (!row) return;
  const expenseLines = (row.data.expenseLines ?? []).filter((item) => item.id !== id);
  if (expenseLines.length === (row.data.expenseLines ?? []).length) return;
  await writeBook(sql, { ...row.data, expenseLines }, row.touches ?? {});
}

async function writeBook(
  sql: Awaited<ReturnType<typeof import("@/lib/db").getSql>>,
  book: LedgerData,
  touches: Record<string, string>,
) {
  await sql.query(
    `insert into centre_book (id, data, touches, updated_at)
     values ('centre', $1::jsonb, $2::jsonb, now())
     on conflict (id) do update set data = excluded.data, touches = excluded.touches, updated_at = now()`,
    [JSON.stringify(book), JSON.stringify(touches)],
  );
}
