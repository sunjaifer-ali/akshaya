import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { acceptRequest, applyRepayment, canEditAdvance, combineCreditPayments, countsInCentreClose, creditGivenAfterPersonal, creditOwing, personalCreditAdjustments, shouldSignalCreditPaid, todayCreditPaid } from "./credit-link.ts";
import { checkClose } from "./cash.ts";

describe("credit id repayments", () => {
  it("fully repays one credit on the same day", () => {
    const next = applyRepayment({ id: "c1", opened: 250, paid: 0, balance: 250 }, 250);
    assert.equal(next.balance, 0);
  });

  it("keeps a partial balance", () => {
    const next = applyRepayment({ id: "c1", opened: 250, paid: 0, balance: 250 }, 100);
    assert.equal(next.balance, 150);
  });

  it("applies several partials only to the selected credit", () => {
    const first = applyRepayment({ id: "c1", opened: 400, paid: 0, balance: 400 }, 100);
    const second = applyRepayment(first, 50);
    const other = { id: "c2", opened: 400, paid: 0, balance: 400 };
    assert.equal(second.balance, 250);
    assert.equal(other.balance, 400);
  });

  it("rejects too much, zero and negative", () => {
    const line = { id: "c1", opened: 100, paid: 0, balance: 100 };
    assert.throws(() => applyRepayment(line, 101));
    assert.throws(() => applyRepayment(line, 0));
    assert.throws(() => applyRepayment(line, -5));
  });

  it("uses the request key to stop a repeat", () => {
    const seen = new Set<string>();
    assert.equal(acceptRequest(seen, "req-1"), true);
    assert.equal(acceptRequest(seen, "req-1"), false);
    assert.equal(acceptRequest(seen, "req-2"), true);
  });

  it("keeps the closing formula", () => {
    const notes = { n10: 0, n20: 0, n50: 0, n100: 0, n200: 0, n500: 10 };
    const prev = { date: "2026-11-01", notes, eDistrict: 0, csc: 0, bank: 0, draft: false, accepted: true, creditGiven: [], creditPaid: [], fixed: 0 };
    const day = { date: "2026-11-02", amount: 500, note: "Entered on the counter", personalGpay: 0, departmentGpay: 0, bankDepartment: 0 };
    const today = { ...prev, date: "2026-11-02", notes: { ...notes, n500: 11 }, creditGiven: [{ amount: 200, customer: "Raju" }], creditPaid: [{ amount: 100, name: "Raju" }] };
    const check = checkClose(today as never, [prev, today] as never, [day] as never, [], []);
    assert.equal(check.difference, 100);
  });

  it("keeps an old unpaid credit selectable and mixes old and new payments", () => {
    const credits = [
      { id: "old-1", customer: "Raju", mobile: "999", date: "2026-11-01", opened: 1000 },
      { id: "old-2", customer: "Raju", mobile: "999", date: "2026-11-01", opened: 400 },
    ];
    const afterOld = combineCreditPayments(credits, [
      { name: "Raju", mobile: "999", amount: 200, sourceDate: "2026-11-01" },
    ]);
    assert.equal(afterOld.find((line) => line.id === "old-1")?.balance, 1000);
    assert.equal(afterOld.find((line) => line.id === "old-2")?.balance, 400);
    const mixed = combineCreditPayments(
      [{ id: "old-1", customer: "Raju", mobile: "999", date: "2026-11-01", opened: 1000 }],
      [
        { name: "Raju", mobile: "999", amount: 200, sourceDate: "2026-11-01" },
        { creditId: "old-1", name: "Raju", mobile: "999", amount: 300 },
      ],
    );
    assert.equal(mixed[0].balance, 500);
  });

  it("does not move a new payment onto the other same-day credit", () => {
    const lines = combineCreditPayments(
      [
        { id: "old-1", customer: "Raju", mobile: "999", date: "2026-11-01", opened: 1000 },
        { id: "old-2", customer: "Raju", mobile: "999", date: "2026-11-01", opened: 400 },
      ],
      [{ creditId: "old-2", name: "Raju", mobile: "999", amount: 100 }],
    );
    assert.equal(lines.find((line) => line.id === "old-1")?.balance, 1000);
    assert.equal(lines.find((line) => line.id === "old-2")?.balance, 300);
  });

  it("signals a refresh only after a committed repayment", () => {
    assert.equal(shouldSignalCreditPaid(true), true);
    assert.equal(shouldSignalCreditPaid(false), false);
  });

  it("counts one old repayment and does not double-count a new one", () => {
    const credits = [{ id: "old-1", customer: "Raju", mobile: "999", date: "2026-11-01", opened: 1000 }];
    const payments = [
      { name: "Raju", mobile: "999", amount: 200, sourceDate: "2026-11-01" },
      { creditId: "old-1", name: "Raju", mobile: "999", amount: 300, sourceDate: "2026-11-01" },
    ];
    assert.equal(creditOwing(credits, payments, "old-1"), 500);
  });

  it("leaves an unmatched old repayment unallocated", () => {
    const lines = combineCreditPayments(
      [{ id: "old-1", customer: "Raju", mobile: "999", date: "2026-11-01", opened: 1000 }],
      [{ name: "Raju", mobile: "888", amount: 200, sourceDate: "2026-11-01" }],
    );
    assert.equal(lines[0].balance, 1000);
  });

  it("keeps same-day personal GPay out of credit given without changing the rest", () => {
    const opening = 34061;
    const known = 100;
    const credit = { amount: 200, creditId: "c1" };
    const expectClose = (given: number, paid: number) => opening + known + paid - given;
    const givenOf = (rows: { amount: number; creditId?: string; personalGpay: boolean }[]) =>
      creditGivenAfterPersonal([credit], rows).reduce((sum, line) => sum + line.amount, 0);
    const paidOf = (rows: { amount: number; personalGpay: boolean }[]) =>
      rows.filter((row) => countsInCentreClose("debit", row.personalGpay)).reduce((sum, row) => sum + row.amount, 0);

    assert.equal(givenOf([{ amount: 200, creditId: "c1", personalGpay: true }]), 0);
    assert.equal(expectClose(0, 0), 34161);

    assert.equal(givenOf([{ amount: 100, creditId: "c1", personalGpay: true }]), 100);
    assert.equal(expectClose(100, 0), 34061);

    const mixed = [
      { amount: 100, creditId: "c1", personalGpay: true },
      { amount: 100, creditId: "c1", personalGpay: false },
    ];
    assert.equal(givenOf(mixed), 100);
    assert.equal(paidOf(mixed), 100);
    assert.equal(expectClose(100, 100), 34161);

    assert.equal(givenOf([{ amount: 200, creditId: "c1", personalGpay: false }]), 200);
    assert.equal(paidOf([{ amount: 200, personalGpay: false }]), 200);
    assert.equal(expectClose(200, 200), 34161);

    assert.equal(givenOf([]), 200);
    assert.equal(expectClose(200, 0), 33961);

    assert.equal(givenOf([
      { amount: 80, creditId: "c1", personalGpay: true },
      { amount: 120, creditId: "c1", personalGpay: true },
    ]), 0);

    assert.equal(givenOf([{ amount: 200, creditId: "older", personalGpay: true }]), 200);
    assert.equal(expectClose(200, 0), 33961);
    const owing = (rows: { amount: number; creditId?: string }[]) =>
      creditOwing([{ id: "c1", customer: "A", mobile: "", date: "2026-12-08", opened: 200 }], rows.map((row) => ({ creditId: row.creditId, name: "A", mobile: "", amount: row.amount })), "c1");
    assert.equal(owing([{ amount: 200, creditId: "c1" }]), 0);
    assert.equal(owing([{ amount: 100, creditId: "c1" }]), 100);
    assert.equal(owing([]), 200);
  });

  it("keeps a personal GPay repayment out of the centre close", () => {
    assert.equal(countsInCentreClose("debit", false), true);
    assert.equal(countsInCentreClose("debit", true), false);
    assert.equal(countsInCentreClose("credit", false), false);
    const repayments = [
      { kind: "debit", amount: 500, personalGpay: false },
      { kind: "debit", amount: 500, personalGpay: true },
    ];
    const centre = repayments.filter((row) => countsInCentreClose(row.kind, row.personalGpay)).reduce((sum, row) => sum + row.amount, 0);
    assert.equal(centre, 500);
  });

  it("keeps the service charge and applies personal service and department", () => {
    const credit = [{ creditId: "bill", amount: 120, serviceCharge: 20 }];
    const opening = 34061;
    const expectClose = (known: number, personalService: number, personalDepartment: number, given: number, paid: number) =>
      opening + known - personalService - personalDepartment + paid - given;

    const full = personalCreditAdjustments(credit, [{ creditId: "bill", amount: 120, personalGpay: true }]);
    assert.deepEqual(full, { personalService: 20, personalDepartment: 100 });
    assert.equal(expectClose(20, full.personalService, full.personalDepartment, 0, 0), 33961);

    const fifty = personalCreditAdjustments(credit, [{ creditId: "bill", amount: 50, personalGpay: true }]);
    assert.deepEqual(fifty, { personalService: 20, personalDepartment: 30 });
    assert.equal(expectClose(20, fifty.personalService, fifty.personalDepartment, 70, 0), 33961);

    const hundred = personalCreditAdjustments(credit, [{ creditId: "bill", amount: 100, personalGpay: true }]);
    assert.deepEqual(hundred, { personalService: 20, personalDepartment: 80 });
    assert.equal(expectClose(20, hundred.personalService, hundred.personalDepartment, 20, 0), 33961);

    assert.deepEqual(personalCreditAdjustments(credit, [{ creditId: "bill", amount: 120, personalGpay: false }]), { personalService: 0, personalDepartment: 0 });
    assert.equal(expectClose(20, 0, 0, 120, 120), 34081);

    assert.deepEqual(personalCreditAdjustments(credit, [{ creditId: "older", amount: 120, personalGpay: true }]), { personalService: 0, personalDepartment: 0 });
    assert.equal(expectClose(20, 0, 0, 120, 0), 33961);

    const two = [
      { creditId: "one", amount: 120, serviceCharge: 20 },
      { creditId: "two", amount: 80, serviceCharge: 10 },
    ];
    assert.deepEqual(personalCreditAdjustments(two, [{ creditId: "one", amount: 120, personalGpay: true }]), { personalService: 20, personalDepartment: 100 });

    const parts = personalCreditAdjustments(credit, [
      { creditId: "bill", amount: 30, personalGpay: true },
      { creditId: "bill", amount: 40, personalGpay: true },
    ]);
    assert.deepEqual(parts, { personalService: 20, personalDepartment: 50 });
    assert.equal(parts.personalService + parts.personalDepartment, 70);

    const again = personalCreditAdjustments(credit, [{ creditId: "bill", amount: 120, personalGpay: true }]);
    assert.deepEqual(again, full);

    const notes = { n10: 0, n20: 0, n50: 0, n100: 0, n200: 0, n500: 0 };
    const open = { date: "2026-12-07", notes, eDistrict: 0, csc: 0, bank: 34061, draft: false, accepted: true, creditGiven: [], creditPaid: [], fixed: 0 };
    const today = { ...open, date: "2026-12-08", bank: 33961, creditGiven: [], creditPaid: [] };
    const day = { date: "2026-12-08", amount: 20, note: "Entered on the counter", personalGpay: 20, departmentGpay: 100, bankDepartment: 0 };
    const check = checkClose(today as never, [open, today] as never, [day] as never, [], []);
    assert.equal(check.collected, 20);
    assert.equal(check.personalGpay, 20);
    assert.equal(check.departmentGpay, 100);
    assert.equal(check.creditGiven, 0);
    assert.equal(check.creditPaid, 0);
    assert.equal(check.difference, 0);
  });

  it("reduces expected closing once for a cash advance refund", () => {
    const notes = { n10: 0, n20: 0, n50: 0, n100: 0, n200: 0, n500: 0 };
    const open = { date: "2026-12-07", notes, eDistrict: 0, csc: 0, bank: 34061, draft: false, accepted: true, creditGiven: [], creditPaid: [], fixed: 0, advanceHeld: 1000 };
    const today = { ...open, date: "2026-12-08", bank: 33061, advanceHeld: 0, advanceRefunded: 1000 };
    const day = { date: "2026-12-08", amount: 0, note: "Entered on the counter", personalGpay: 0, departmentGpay: 0, bankDepartment: 0 };
    const check = checkClose(today as never, [open, today] as never, [day] as never, [], []);
    assert.equal(check.advanceRefunded, 1000);
    assert.equal(check.advanceServed, 0);
    assert.equal(check.difference, 0);
  });

  it("blocks edits that would rewrite refund history", () => {
    assert.equal(canEditAdvance({ refundedOn: "2026-12-09" }), false);
    assert.equal(canEditAdvance({ refundedOn: null }), true);
    assert.equal(canEditAdvance({}), true);
  });

  it("uses the live repayment list once, not the old stamp as well", () => {
    assert.equal(todayCreditPaid([{ amount: 100 }], [{ amount: 100 }]), 100);
    assert.equal(todayCreditPaid([{ amount: 100 }, { amount: 50 }], [{ amount: 100 }]), 150);
    assert.equal(todayCreditPaid(null, [{ amount: 100 }]), 100);
    assert.equal(todayCreditPaid([], [{ amount: 100 }]), 0);
    const notes = { n10: 0, n20: 0, n50: 0, n100: 0, n200: 0, n500: 10 };
    const open = { date: "2026-12-01", notes, eDistrict: 0, csc: 0, bank: 0, draft: false, accepted: true, creditGiven: [], creditPaid: [], fixed: 0 };
    const paid = todayCreditPaid([{ amount: 100 }], [{ amount: 0 }]);
    const today = { ...open, date: "2026-12-02", bank: 300, creditGiven: [{ amount: 300, customer: "A" }], creditPaid: [{ amount: paid, name: "A" }] };
    const day = { date: "2026-12-02", amount: 500, note: "Entered on the counter", personalGpay: 0, departmentGpay: 0, bankDepartment: 0 };
    const check = checkClose(today as never, [open, today] as never, [day] as never, [], []);
    assert.equal(check.creditPaid, 100);
    assert.equal(check.difference, 0);
  });
});
