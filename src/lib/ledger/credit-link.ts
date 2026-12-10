export type CreditLine = { id: string; opened: number; paid: number; balance: number };

export function applyRepayment(line: CreditLine, amount: number): CreditLine {
  const take = Math.round(amount);
  if (!Number.isFinite(take) || take <= 0) throw new Error("Enter the amount.");
  if (take > line.balance) throw new Error("That customer does not owe this much. Pick the credit.");
  return { ...line, paid: line.paid + take, balance: line.balance - take };
}

export const CREDIT_PAID_EVENT = "akshaya-credit-paid";
export const CREDIT_PAID_KEY = "akshaya-credit-paid";

export function shouldSignalCreditPaid(committed: boolean): boolean {
  return committed;
}

export function signalCreditPaid(): void {
  if (typeof window === "undefined" || !shouldSignalCreditPaid(true)) return;
  window.dispatchEvent(new Event(CREDIT_PAID_EVENT));
  try {
    localStorage.setItem(CREDIT_PAID_KEY, String(Date.now()));
  } catch {
    // A private window can still refresh this tab from the event above.
  }
}

export function todayCreditPaid(live: { amount: number }[] | null, stamp: { amount: number }[]): number {
  const rows = live ?? stamp;
  return rows.reduce((sum, row) => sum + (Math.round(Number(row.amount)) || 0), 0);
}

export function combineCreditPayments(
  credits: { id: string; customer: string; mobile: string; date: string; opened: number }[],
  payments: { creditId?: string; name: string; mobile: string; amount: number; sourceDate?: string }[],
): { id: string; balance: number }[] {
  const lines = credits.map((credit) => ({ ...credit, balance: credit.opened }));
  for (const payment of payments) {
    if (payment.creditId) {
      const line = lines.find((item) => item.id === payment.creditId);
      if (!line || payment.amount > line.balance) continue;
      line.balance -= payment.amount;
      continue;
    }
    const dated = lines.filter(
      (item) => item.customer === payment.name && item.date === (payment.sourceDate || "") && item.mobile === payment.mobile,
    );
    if (dated.length !== 1 || payment.amount > dated[0].balance) continue;
    dated[0].balance -= payment.amount;
  }
  return lines.map(({ id, balance }) => ({ id, balance }));
}

export function creditOwing(
  credits: { id: string; customer: string; mobile: string; date: string; opened: number }[],
  payments: { creditId?: string; name: string; mobile: string; amount: number; sourceDate?: string }[],
  creditId: string,
): number {
  return combineCreditPayments(credits, payments).find((line) => line.id === creditId)?.balance ?? 0;
}

export function countsInCentreClose(kind: string, personalGpay: boolean): boolean {
  return kind === "debit" && !personalGpay;
}

export function creditGivenAfterPersonal<T extends { amount: number; creditId?: string }>(
  given: T[],
  repayments: { amount: number; creditId?: string; personalGpay: boolean }[],
): T[] {
  const personal = new Map<string, number>();
  for (const row of repayments) {
    if (!row.personalGpay || !row.creditId) continue;
    personal.set(row.creditId, (personal.get(row.creditId) ?? 0) + (Math.round(row.amount) || 0));
  }
  return given.flatMap((line) => {
    const take = line.creditId ? Math.min(line.amount, personal.get(line.creditId) ?? 0) : 0;
    const amount = line.amount - take;
    return amount > 0 ? [{ ...line, amount }] : [];
  });
}

export function personalCreditAdjustments(
  credits: { creditId: string; amount: number; serviceCharge: number }[],
  repayments: { creditId: string; amount: number; personalGpay: boolean }[],
): { personalService: number; personalDepartment: number } {
  const personal = new Map<string, number>();
  for (const row of repayments) {
    if (!row.personalGpay || !row.creditId) continue;
    personal.set(row.creditId, (personal.get(row.creditId) ?? 0) + (Math.round(row.amount) || 0));
  }
  let personalService = 0;
  let personalDepartment = 0;
  const seen = new Set<string>();
  for (const credit of credits) {
    if (!credit.creditId || seen.has(credit.creditId)) continue;
    seen.add(credit.creditId);
    const paid = personal.get(credit.creditId) ?? 0;
    if (paid <= 0) continue;
    const service = Math.max(0, Math.round(credit.serviceCharge) || 0);
    const total = Math.max(service, Math.round(credit.amount) || 0);
    const department = Math.max(0, total - service);
    const serviceCovered = Math.min(service, paid);
    const departmentCovered = Math.min(department, Math.max(0, paid - serviceCovered));
    personalService += serviceCovered;
    personalDepartment += departmentCovered;
  }
  return { personalService, personalDepartment };
}

export function canEditAdvance(row: { refundedOn?: string | null }): boolean {
  return !row.refundedOn;
}

export function acceptRequest(seen: Set<string>, key: string): boolean {
  if (!key) throw new Error("Pick the credit.");
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}
