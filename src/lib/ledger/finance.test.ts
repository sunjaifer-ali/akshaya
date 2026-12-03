import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { centreSnapshot, growthOf, lastYearFigure, payFor, staffMonthRows } from "./calc.ts";
import { checkClose, closingTotal, creditRelation, emptyNotes, matchCredits, moneyInHand } from "./cash.ts";
import type { CashClose, CollectionDay, Employee, ExpenseLine, LeaveMark, SalaryPaid } from "./types.ts";

function notes(cash = 0): CashClose["notes"] {
  return { ...emptyNotes(), n100: cash / 100 };
}

function close(date: string, bank: number, extra: Partial<CashClose> = {}): CashClose {
  return {
    date,
    notes: emptyNotes(),
    eDistrict: 0,
    csc: 0,
    credits: 0,
    bank,
    fixed: 0,
    creditPaid: [],
    creditGiven: [],
    countedBy: "",
    accepted: true,
    ...extra,
  };
}

function counter(date: string, amount: number, extra: Partial<CollectionDay> = {}): CollectionDay {
  return { date, amount, note: "Entered on the counter", splits: {}, ...extra };
}

function staff(id: string, basic = 30000): Employee {
  return { id, name: id, role: "Staff", basic, incentive: 0, active: true };
}

function credit(date: string, customer: string, mobile: string, balance: number) {
  return { date, customer, mobile, staff: "", opened: balance, paid: 0, balance };
}

function pay(id: string, name: string, mobile: string, amount: number, date: string, sourceDate = "") {
  return { id, name, mobile, amount, date, sourceDate };
}

describe("daily closing", () => {
  it("balances a normal day", () => {
    const last = close("2026-11-02", 10000);
    const row = close("2026-11-03", 13400, {
      creditPaid: [{ name: "A", amount: 200 }],
      creditGiven: [{ employeeId: "e1", customer: "A", amount: 400 }],
      advanceServed: 100,
      cashIn: 300,
      profitTaken: 50,
    });
    const days = [counter("2026-11-03", 5000, { personalGpay: 1000, bankDepartment: 500 })];
    const check = checkClose(row, [last, row], days, [], [{ date: "2026-11-03", amount: 50 }]);
    assert.equal(check.last, 10000);
    assert.equal(check.collected, 5000);
    assert.equal(check.difference, 0);
    assert.equal(check.unfixed, 0);
  });

  it("keeps the opening when nothing is collected", () => {
    const last = close("2026-11-02", 10000);
    const row = close("2026-11-03", 10000);
    const check = checkClose(row, [last, row], [counter("2026-11-03", 0)], []);
    assert.equal(check.collected, 0);
    assert.equal(check.difference, 0);
  });

  it("does not give a difference when a working day is missing", () => {
    const last = close("2026-11-02", 10000);
    const row = close("2026-11-04", 10000);
    const check = checkClose(row, [last, row], [counter("2026-11-04", 100)], []);
    assert.equal(check.difference, null);
    assert.ok(check.missing.includes("2026-11-03"));
  });

  it("counts cash, wallets and bank, and keeps credit out of the cash total", () => {
    const row = close("2026-11-03", 30, { notes: notes(200), eDistrict: 10, csc: 20, credits: 99 });
    assert.equal(moneyInHand(row), 260);
    assert.equal(closingTotal(row), 359);
  });
});

describe("salary", () => {
  const person = staff("s1");

  it("deducts one day of basic for a full unpaid day", () => {
    const pay = payFor(person, 0, 1, 30, 30, true);
    assert.equal(pay.basicPayable, 29000);
    assert.equal(pay.lwpDays, 1);
  });

  it("deducts half a day of basic for a half day", () => {
    const pay = payFor(person, 0, 0.5, 30, 30, true);
    assert.equal(pay.basicPayable, 29500);
    assert.equal(pay.lwpDays, 0.5);
  });

  it("does not deduct paid leave", () => {
    const pay = payFor(person, 0, 0, 30, 30, true);
    assert.equal(pay.basicPayable, 30000);
  });

  it("deducts nothing when the setting is off", () => {
    const pay = payFor(person, 0, 2, 30, 30, false);
    assert.equal(pay.basicPayable, 30000);
    assert.equal(pay.lwpDays, 0);
  });

  it("pays only the elapsed part of an incomplete month", () => {
    const pay = payFor(person, 0, 0, 30, 15, true);
    assert.equal(pay.basicPayable, 15000);
  });

  it("keeps a confirmed salary instead of recalculating it", () => {
    const leaves: LeaveMark[] = [{ employeeId: "s1", date: "2026-11-02", code: "LWP" }];
    const confirmed: SalaryPaid = { employeeId: "s1", month: "2026-11", basic: 11111, incentive: 222, confirmed: true };
    const rows = staffMonthRows([person], [], [], leaves, [], "2026-11", 0, true, "", [confirmed]);
    assert.equal(rows[0].pay.basicPayable, 11111);
    assert.equal(rows[0].pay.incentive, 222);
    assert.equal(rows[0].pay.gross, 11333);
  });
});

describe("credit", () => {
  it("places one clear credit with no mobile", () => {
    const result = matchCredits([credit("2026-11-01", "Raju", "", 200)], [pay("p", "Raju", "", 200, "2026-12-02")]);
    assert.equal(result.lines[0].balance, 0);
    assert.equal(result.unallocated.length, 0);
  });

  it("keeps the remainder of a partial payment", () => {
    const result = matchCredits([credit("2026-11-01", "Raju", "", 250)], [pay("p", "Raju", "", 100, "2026-12-02")]);
    assert.equal(result.lines[0].balance, 150);
  });

  it("holds an excess payment", () => {
    const result = matchCredits([credit("2026-11-01", "Raju", "", 250)], [pay("p", "Raju", "", 300, "2026-12-02")]);
    assert.equal(result.lines[0].balance, 0);
    assert.equal(result.unallocated[0].amount, 50);
  });

  it("does not place two credits that cannot be told apart", () => {
    const result = matchCredits(
      [credit("2026-11-01", "Raju", "", 250), credit("2026-11-01", "Raju", "", 250)],
      [pay("p", "Raju", "", 250, "2026-12-02")],
    );
    assert.equal(result.unallocated[0].amount, 250);
    assert.equal(result.unallocated[0].choices.length, 0);
    assert.match(result.unallocated[0].reason, /cannot be told apart/);
  });

  it("does not merge different mobiles", () => {
    assert.equal(creditRelation("Raju", "9000000001", "Raju", "9000000002"), "different");
    const result = matchCredits([credit("2026-11-01", "Raju", "9000000001", 200)], [pay("p", "Raju", "9000000002", 200, "2026-12-02")]);
    assert.equal(result.lines[0].balance, 200);
    assert.equal(result.unallocated[0].choices.length, 0);
  });

  it("asks before placing a payment that has a mobile onto a credit that has none", () => {
    const result = matchCredits([credit("2026-11-01", "Ayshabi", "", 250)], [pay("p", "Ayshabi", "9947874874", 250, "2026-12-02")]);
    assert.equal(result.lines[0].balance, 250);
    assert.equal(result.unallocated[0].choices.length, 1);
    assert.match(result.unallocated[0].reason, /no mobile/);
  });
});

describe("profit and growth", () => {
  it("excludes self expenses from centre cost", () => {
    const lines: ExpenseLine[] = [
      { id: "1", month: "2026-11", name: "Tea", category: "general", amount: 2000 },
      { id: "2", month: "2026-11", name: "Personal", category: "self", amount: 500 },
    ];
    const days = [counter("2026-11-03", 10000)];
    const snap = centreSnapshot([], days, [], [], [], {}, {}, "2026-11", true, "", [], [], lines);
    assert.equal(snap.collection, 10000);
    assert.equal(snap.expense, 2000);
    assert.equal(snap.selfExpense, 500);
    assert.equal(snap.margin, 8000);
    assert.equal(snap.marginPct, 80);
  });

  it("compares with last year and stays blank when last year is missing", () => {
    assert.deepEqual(growthOf(12000, 10000), { diff: 2000, pct: 20 });
    assert.deepEqual(growthOf(12000, null), { diff: null, pct: null });
    assert.equal(growthOf(100, 0).pct, null);
    const missing = lastYearFigure([], {}, "2026-11");
    assert.equal(missing.amount, null);
    assert.equal(missing.source, "none");
  });
});
