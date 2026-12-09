import { addDays, isSunday } from "@/lib/ledger/dates";
import { dayOn } from "@/lib/ledger/calc";
import type { CashClose, CollectionDay, NoteCounts } from "@/lib/ledger/types";

export const NOTE_ROWS = [
  { key: "n10", face: 10 },
  { key: "n20", face: 20 },
  { key: "n50", face: 50 },
  { key: "n100", face: 100 },
  { key: "n200", face: 200 },
  { key: "n500", face: 500 },
] as const;

export function emptyNotes(): NoteCounts {
  return { n10: 0, n20: 0, n50: 0, n100: 0, n200: 0, n500: 0 };
}

export function creditPaidTotal(row: CashClose): number {
  return (row.creditPaid ?? []).reduce((sum, item) => sum + (item.amount || 0), 0);
}

export function creditGivenTotal(row: CashClose): number {
  return (row.creditGiven ?? []).reduce((sum, item) => sum + (item.amount || 0), 0);
}

export function creditGivenInMonth(closes: CashClose[], month: string): { employeeId: string; amount: number }[] {
  const totals = new Map<string, number>();
  for (const row of closes) {
    if (!row.date.startsWith(month)) continue;
    for (const item of row.creditGiven ?? []) {
      if (!item.amount) continue;
      const key = item.employeeId || "";
      totals.set(key, (totals.get(key) ?? 0) + item.amount);
    }
  }
  return [...totals.entries()]
    .map(([employeeId, amount]) => ({ employeeId, amount }))
    .sort((a, b) => b.amount - a.amount);
}


export type CreditOpen = {
  date: string;
  customer: string;
  mobile: string;
  staff: string;
  opened: number;
  paid: number;
  balance: number;
};

export type CreditPay = {
  id?: string;
  name: string;
  mobile: string;
  amount: number;
  date: string;
  sourceDate: string;
};

export type CreditChoice = {
  date: string;
  customer: string;
  mobile: string;
  balance: number;
};

export type UnallocatedPay = {
  id: string;
  name: string;
  mobile: string;
  amount: number;
  date: string;
  sourceDate: string;
  reason: string;
  choices: CreditChoice[];
};

export function normCreditName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function normMobile(mobile: string): string {
  return mobile.replace(/\D/g, "");
}

export function creditRelation(
  payName: string,
  payMobile: string,
  lineName: string,
  lineMobile: string,
): "same" | "different" | "ambiguous" {
  const left = normCreditName(payName);
  const right = normCreditName(lineName);
  if (!left || !right || left !== right) return "different";
  const a = normMobile(payMobile);
  const b = normMobile(lineMobile);
  if (a && b) return a === b ? "same" : "different";
  if (!a && !b) return "same";
  return "ambiguous";
}

function applyTo(lines: CreditOpen[], targets: CreditOpen[], left: number): number {
  const ordered = [...targets].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const line of ordered) {
    if (left <= 0) break;
    const take = Math.min(line.balance, left);
    line.paid += take;
    line.balance -= take;
    left -= take;
  }
  return left;
}

function openChoices(lines: CreditOpen[], name: string, mobile: string): CreditChoice[] {
  return lines
    .filter((line) => line.balance > 0 && creditRelation(name, mobile, line.customer, line.mobile) !== "different")
    .filter((line, _index, all) => all.filter((other) => other.date === line.date && normMobile(other.mobile) === normMobile(line.mobile)).length === 1)
    .map((line) => ({ date: line.date, customer: line.customer, mobile: line.mobile, balance: line.balance }));
}

function holdReason(name: string, mobile: string, lines: CreditOpen[]): string {
  const named = lines.filter((line) => line.balance > 0 && normCreditName(line.customer) === normCreditName(name));
  if (named.length === 0) return "No open credit matches this name.";
  const twins = named.filter((line, _index, all) => !normMobile(line.mobile) && all.filter((other) => other.date === line.date && !normMobile(other.mobile)).length > 1);
  if (twins.length > 0) return "Two credits have the same name and date and no mobile. They cannot be told apart.";
  if (normMobile(mobile) && named.some((line) => !normMobile(line.mobile))) return "Credit has no mobile. Confirm which credit this payment is for.";
  if (named.length > 1) return "More than one credit has this name. Pick the credit.";
  return "Confirm the credit before this payment is placed.";
}

export function matchCredits(
  lines: CreditOpen[],
  payments: CreditPay[],
): { lines: CreditOpen[]; unallocated: UnallocatedPay[] } {
  const open = lines.map((line) => ({ ...line }));
  const unallocated: UnallocatedPay[] = [];
  for (const payment of payments) {
    let left = Math.round(payment.amount);
    if (left <= 0) continue;
    const still = () => open.filter((line) => line.balance > 0);
    const possible = () => still().filter((line) => creditRelation(payment.name, payment.mobile, line.customer, line.mobile) !== "different");
    const same = () => possible().filter((line) => creditRelation(payment.name, payment.mobile, line.customer, line.mobile) === "same");
    if (payment.sourceDate) {
      const dated = possible().filter((line) => line.date === payment.sourceDate);
      if (dated.length === 1) left = applyTo(open, dated, left);
      else if (dated.length > 1) {
        unallocated.push({ ...payment, id: payment.id ?? "", amount: left, reason: holdReason(payment.name, payment.mobile, open), choices: [] });
        continue;
      }
    }
    if (left > 0 && same().length === 1 && possible().length === 1) left = applyTo(open, same(), left);
    if (left > 0) {
      unallocated.push({
        ...payment,
        id: payment.id ?? "",
        amount: left,
        reason: holdReason(payment.name, payment.mobile, open),
        choices: openChoices(open, payment.name, payment.mobile),
      });
    }
  }
  return { lines: open, unallocated };
}

export type UnpaidCreditLine = {
  date: string;
  customer: string;
  staff: string;
  given: number;
  paid: number;
  balance: number;
};

export function unpaidCreditReport(
  closes: CashClose[],
  staffName: (employeeId: string) => string,
): { lines: UnpaidCreditLine[]; listed: number; book: number } {
  const ordered = [...closes].sort((a, b) => (a.date < b.date ? -1 : 1));
  const opened: CreditOpen[] = [];
  const payments: CreditPay[] = [];
  for (const close of ordered) {
    for (const item of close.creditGiven ?? []) {
      if (!item.amount) continue;
      opened.push({
        date: close.date,
        customer: (item.customer ?? "").trim(),
        mobile: "",
        staff: item.employeeId ? staffName(item.employeeId) : "",
        opened: item.amount,
        paid: 0,
        balance: item.amount,
      });
    }
    for (const payment of close.creditPaid ?? []) {
      if (!payment.amount) continue;
      payments.push({ name: payment.name ?? "", mobile: "", amount: payment.amount, date: close.date, sourceDate: "" });
    }
  }
  const matched = matchCredits(opened, payments);
  const latest = ordered.at(-1);
  const book = latest?.credits ?? 0;
  let lines = matched.lines
    .filter((line) => line.balance > 0)
    .map((line) => ({ date: line.date, customer: line.customer, staff: line.staff, given: line.opened, paid: line.paid, balance: line.balance }));
  const listed = lines.reduce((sum, line) => sum + line.balance, 0);
  if (book > listed) {
    lines = [...lines, { date: latest?.date ?? "", customer: "", staff: "", given: book - listed, paid: 0, balance: book - listed }];
  }
  return { lines, listed, book };
}

export function cashInHand(notes: NoteCounts): number {
  return NOTE_ROWS.reduce((sum, row) => sum + row.face * (notes[row.key] || 0), 0);
}

export function countStarted(row: CashClose): boolean {
  return cashInHand(row.notes) > 0 || row.eDistrict > 0 || row.csc > 0 || row.bank > 0;
}

export function closingTotal(row: CashClose): number {
  return moneyInHand(row) + (row.credits || 0);
}

export function moneyInHand(row: CashClose): number {
  return cashInHand(row.notes) + row.eDistrict + row.csc + row.bank;
}

function closeBase(row: CashClose): number {
  // Credit is not cash. A customer who has not paid must not change the closing figure.
  return moneyInHand(row);
}

export function previousClose(rows: CashClose[], date: string): CashClose | null {
  let best: CashClose | null = null;
  for (const row of rows) {
    if (row.date < date && countStarted(row) && !row.draft && (!best || row.date > best.date)) best = row;
  }
  return best;
}

export function aewsCollection(days: CollectionDay[], date: string): number | null {
  const day = dayOn(days, date);
  if (!day || day.amount <= 0) return null;
  if (/centre sheet|month total/i.test(day.note)) return null;
  return day.amount;
}

export function spanDates(fromExclusive: string, toInclusive: string): string[] {
  const out: string[] = [];
  let cursor = addDays(fromExclusive, 1);
  while (cursor <= toInclusive) {
    out.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return out;
}

export function unfixedAmount(difference: number, fixed: number): number {
  if (!difference) return 0;
  const settled = Math.min(Math.max(fixed, 0), Math.abs(difference));
  return difference > 0 ? difference - settled : difference + settled;
}

export type AccountBook = {
  opening: number;
  collections: number;
  otherReceipts: number;
  transfersIn: number;
  expenses: number;
  department: number;
  transfersOut: number;
  expected: number;
  actual: number | null;
  difference: number | null;
};

export type CloseCheck = {
  last: number | null;
  lastDate: string;
  movement: number | null;
  collected: number | null;
  personalGpay: number;
  departmentGpay: number;
  bankDepartment: number;
  advanceHeld: number;
  advanceChange: number;
  advanceServed: number;
  advanceIn: number;
  advanceRefunded: number;
  cashIn: number;
  creditGiven: number;
  creditPaid: number;
  profitTaken: number;
  paidOut: number;
  receipts: number;
  payments: number;
  serviceEarned: number;
  income: number;
  cashBook: AccountBook;
  centreBook: AccountBook;
  personalBook: AccountBook;
  walletBook: AccountBook;
  missing: string[];
  difference: number | null;
  unfixed: number | null;
};

function closeGap(row: CashClose, last: CashClose | null) {
  return {
    advanceHeld: row.advanceHeld ?? 0,
    advanceChange: (row.advanceHeld ?? 0) - (last?.advanceHeld ?? 0),
    advanceServed: row.advanceServed ?? 0,
    profitTaken: row.profitTaken ?? 0,
  };
}

function accountBook(input: Omit<AccountBook, "expected" | "difference">): AccountBook {
  const expected =
    input.opening + input.collections + input.otherReceipts + input.transfersIn - input.expenses - input.department - input.transfersOut;
  return { ...input, expected, difference: input.actual == null ? null : input.actual - expected };
}

function idleBook(): AccountBook {
  return accountBook({ opening: 0, collections: 0, otherReceipts: 0, transfersIn: 0, expenses: 0, department: 0, transfersOut: 0, actual: null });
}

export function checkClose(
  row: CashClose,
  closes: CashClose[],
  days: CollectionDay[],
  holidays: string[],
  payouts: { date: string; amount: number; category?: string }[] = [],
): CloseCheck {
  const last = previousClose(closes, row.date);
  const gap = closeGap(row, last);
  const idle = idleBook();
  const empty = { last: null as number | null, lastDate: "", movement: null as number | null, collected: null as number | null, personalGpay: 0, departmentGpay: 0, bankDepartment: 0, paidOut: 0, receipts: 0, payments: 0, serviceEarned: 0, income: 0, cashBook: idle, centreBook: idle, personalBook: idle, walletBook: idle, ...gap, advanceChange: 0, advanceServed: 0, advanceIn: 0, advanceRefunded: 0, cashIn: 0, creditGiven: 0, creditPaid: 0, missing: [] as string[], difference: null as number | null, unfixed: null as number | null };
  if (!last) return empty;
  const span = spanDates(last.date, row.date);
  const counterDay = (date: string) => {
    const day = dayOn(days, date);
    return day && day.note.startsWith("Entered on the counter") ? day : undefined;
  };
  const paidOut = payouts.reduce((sum, item) => (span.includes(item.date) ? sum + (item.amount || 0) : sum), 0);
  const missing = span.filter((date) => !isSunday(date) && !holidays.includes(date) && !counterDay(date));
  const known = span.reduce((sum, date) => sum + (counterDay(date)?.amount ?? 0), 0);
  const personalGpay = span.reduce((sum, date) => sum + (counterDay(date)?.personalGpay ?? 0), 0);
  const departmentGpay = span.reduce((sum, date) => sum + (counterDay(date)?.departmentGpay ?? 0), 0);
  const bankDepartment = span.reduce((sum, date) => sum + (counterDay(date)?.bankDepartment ?? 0), 0);
  const base = { personalGpay, departmentGpay, bankDepartment, paidOut, ...gap };
  const opening = closeBase(last);
  const movement = closeBase(row) - opening;
  // These belong to their own date. Show them before the balances are typed, and use the same figures in the sum.
  const creditGiven = movementInSpan(closes, row, last.date, creditGivenTotal);
  const creditPaid = movementInSpan(closes, row, last.date, creditPaidTotal);
  const advanceIn = movementInSpan(closes, row, last.date, (item) => Math.max(0, item.advanceIn ?? 0));
  const advanceServed = movementInSpan(closes, row, last.date, (item) => item.advanceServed ?? 0);
  const advanceRefunded = movementInSpan(closes, row, last.date, (item) => item.advanceRefunded ?? 0);
  const transfer = row.profitTaken ?? 0;
  const cashIn = Math.max(0, Math.round(row.cashIn ?? 0));
  if (!countStarted(row) && !row.accepted) {
    return { ...empty, last: opening, lastDate: last.date, collected: missing.length > 0 ? null : known, ...base, advanceIn, advanceServed, advanceRefunded, cashIn, creditGiven, creditPaid, missing };
  }
  if (missing.length > 0) {
    return { ...empty, last: opening, lastDate: last.date, movement, ...base, advanceIn, advanceServed, advanceRefunded, cashIn, creditGiven, creditPaid, missing };
  }
  const personalWhole = personalGpay + departmentGpay;
  const centreService = Math.max(0, known - personalGpay);
  const departmentOut = departmentGpay + bankDepartment;
  // Cash in is money added from the owner's bank on this day only. It is already inside
  // the counted closing, so it is added to the expected figure and is not income.
  const expected = opening + known - personalWhole - bankDepartment + creditPaid + advanceIn + cashIn - creditGiven - advanceServed - advanceRefunded - paidOut - transfer;
  const actual = closeBase(row);
  const difference = actual - expected;
  return {
    last: opening,
    lastDate: last.date,
    movement,
    collected: known,
    ...base,
    receipts: centreService,
    payments: paidOut + transfer + departmentOut,
    serviceEarned: known,
    income: known - paidOut,
    cashBook: idle,
    centreBook: idle,
    personalBook: idle,
    walletBook: idle,
    advanceIn,
    advanceServed,
    advanceRefunded,
    cashIn,
    creditGiven,
    creditPaid,
    missing: [],
    difference,
    unfixed: unfixedAmount(difference, row.fixed),
  };
}

export type AccountLine = {
  date: string;
  difference: number;
  unfixed: number;
};

function movementInSpan(closes: CashClose[], row: CashClose, lastDate: string, read: (item: CashClose) => number): number {
  const byDate = new Map<string, CashClose>();
  for (const item of closes) {
    if (item.date > lastDate && item.date <= row.date) byDate.set(item.date, item);
  }
  byDate.set(row.date, row);
  let total = 0;
  for (const item of byDate.values()) total += read(item);
  return total;
}

export function accountLines(
  closes: CashClose[],
  days: CollectionDay[],
  holidays: string[],
  payouts: { date: string; amount: number }[] = [],
): AccountLine[] {
  return [...closes]
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .flatMap((row) => {
      if (row.draft) return [];
      const check = checkClose(row, closes, days, holidays, payouts);
      if (check.difference == null || check.unfixed == null || check.difference === 0) return [];
      return [{ date: row.date, difference: check.difference, unfixed: check.unfixed }];
    });
}
