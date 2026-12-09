import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { inr, pct, signedInr } from "@/lib/format";
import { centreSnapshot, employeeSplitSum, recordedAttendance, staffMonthRows, payoutTotal, type CentreSnapshot, type MonthAttendance, type StaffMonthRow } from "@/lib/ledger/calc";
import { addDays, formatDay, formatMonthShort, fyLabel, fyMonths, fyStartYear } from "@/lib/ledger/dates";
import { loginLog } from "@/lib/centre.functions";
import { downloadWorkbook, type Sheet } from "@/lib/excel";
import { useLedger } from "@/lib/ledger/store";
import { expenseKindLabel, payoutLabel, type Employee, type LedgerData } from "@/lib/ledger/types";
import { readReport, type ReportKind } from "@/lib/search";
import { useTodayKey } from "@/lib/use-today";

export const Route = createFileRoute("/reports")({
  validateSearch: readReport,
  component: ReportsPage,
});

const MENU: { id: ReportKind; label: string }[] = [
  { id: "centre", label: "Centre" },
  { id: "staff", label: "Staff and pay" },
  { id: "expenses", label: "Expenses" },
  { id: "leave", label: "Leave" },
  { id: "transfers", label: "Transfers" },
  { id: "logins", label: "Logins" },
  { id: "accountant", label: "Accountant" },
];

function ReportsPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const today = useTodayKey();
  const book = useLedger();
  const anchor = today ? today.slice(0, 7) : "2026-10";
  const fy = Number(search.fy || fyStartYear(anchor));
  const kind: ReportKind = search.r ?? "centre";
  const logDate = search.d || today || "";
  const months = fyMonths(fy);
  const snaps = months.map((month) =>
    centreSnapshot(
      book.employees,
      book.days,
      book.perfOverrides,
      book.leaves,
      book.holidays,
      book.expenses,
      book.lyOverrides,
      month,
      book.deductLwp,
      today,
      book.payouts ?? [],
      book.salaryPaid ?? [],
      book.expenseLines ?? [],
    ),
  );
  const shown = snaps.filter((row) => monthCounts(row, anchor, book.leaves));
  const people = shown.map((row) => ({
    month: row.month,
    rows: staffMonthRows(
      book.employees,
      book.days,
      book.perfOverrides,
      book.leaves,
      book.holidays,
      row.month,
      row.collection,
      book.deductLwp,
      today,
      book.salaryPaid ?? [],
    ),
  }));

  const [excelNote, setExcelNote] = useState("");
  const [accountMonth, setAccountMonth] = useState("");
  const [accountYear, setAccountYear] = useState(false);
  const pickedMonth = months.includes(accountMonth)
    ? accountMonth
    : today && months.includes(today.slice(0, 7))
      ? today.slice(0, 7)
      : months[months.length - 1];
  const go = (nextFy: number, nextKind: ReportKind, nextDate = logDate) => {
    void navigate({ search: { fy: String(nextFy), r: nextKind, d: nextDate || undefined } });
  };
  const saveExcel = () => {
    setExcelNote("");
    void buildReportWorkbook(kind, fyLabel(fy), logDate, shown, people, book, pickedMonth, today || "", accountYear, months)
      .then((file) => downloadWorkbook(file.name, file.sheets))
      .then(() => setExcelNote("Excel file downloaded."))
      .catch((error: unknown) => setExcelNote(error instanceof Error ? error.message : "Excel file was not created."));
  };

  return (
    <div className="report-sheet">
      <PageHeader
        kicker="REPORTS"
        title={titleOf(kind)}
        actions={
          kind === "logins" ? (
            <div className="no-print flex items-center gap-2">
              <Button variant="secondary" size="icon" aria-label="Previous day" onClick={() => go(fy, kind, addDays(logDate, -1))}>
                <ChevronLeft className="size-4" />
              </Button>
              <input
                type="date"
                aria-label="Login date"
                className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
                value={logDate}
                onChange={(event) => {
                  if (event.target.value) go(fy, kind, event.target.value);
                }}
              />
              <Button variant="secondary" size="icon" aria-label="Next day" onClick={() => go(fy, kind, addDays(logDate, 1))}>
                <ChevronRight className="size-4" />
              </Button>
              <Button variant="secondary" onClick={() => window.print()}>
                Print
              </Button>
              <Button variant="secondary" onClick={saveExcel}>
                Excel
              </Button>
            </div>
          ) : (
          <div className="no-print flex items-center gap-2">
            <Button variant="secondary" size="icon" aria-label="Previous year" onClick={() => go(fy - 1, kind)}>
              <ChevronLeft className="size-4" />
            </Button>
            <p className="min-w-28 text-center text-sm font-medium">{fyLabel(fy)}</p>
            <Button variant="secondary" size="icon" aria-label="Next year" onClick={() => go(fy + 1, kind)}>
              <ChevronRight className="size-4" />
            </Button>
            <Button variant="secondary" onClick={() => window.print()}>
              Print
            </Button>
            <Button variant="secondary" onClick={saveExcel}>
              Excel
            </Button>
          </div>
          )
        }
      />

      {excelNote ? <p className="no-print mb-3 text-sm text-muted">{excelNote}</p> : null}
      <div className="no-print mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Consolidated reports">
        {MENU.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={kind === item.id}
            className={cn(
              "min-h-11 rounded-sm px-4 text-sm",
              kind === item.id ? "bg-accent font-medium text-accent-ink" : "border border-line bg-surface text-ink hover:bg-surface-2",
            )}
            onClick={() => go(fy, item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {kind === "logins" ? (
        <LoginStatement date={logDate} />
      ) : kind === "transfers" ? (
        <TransferStatement fy={fy} closes={book.cashCloses} anchor={anchor} />
      ) : kind === "accountant" ? (
        <AccountantFile book={book} month={pickedMonth} months={months} year={accountYear} yearLabel={fyLabel(fy)} onMonth={setAccountMonth} onYear={setAccountYear} />
      ) : shown.length === 0 ? (
        <p className="rounded-xl border border-line bg-surface p-5 text-sm text-muted">Nothing entered for {fyLabel(fy)}.</p>
      ) : kind === "centre" ? (
        <CentreStatement rows={shown} />
      ) : kind === "staff" ? (
        <StaffStatement shown={shown} people={people} />
      ) : kind === "expenses" ? (
        <ExpenseStatement shown={shown} />
      ) : (
        <LeaveStatement shown={shown} />
      )}
    </div>
  );
}

function columnSpend(book: Pick<LedgerData, "expenses" | "payouts">, month: string, categoryId: string): number {
  return (book.expenses[month]?.[categoryId] ?? 0) + payoutTotal(book.payouts, month, categoryId);
}

function monthCounts(row: CentreSnapshot, anchor: string, leaves: { date: string }[]): boolean {
  if (row.collection > 0 || row.expense > 0) return true;
  if (row.month === anchor) return true;
  return leaves.some((mark) => mark.date.startsWith(row.month));
}

function titleOf(kind: ReportKind): string {
  if (kind === "staff") return "Staff and pay";
  if (kind === "expenses") return "Expenses";
  if (kind === "leave") return "Leave";
  if (kind === "logins") return "Login log";
  if (kind === "accountant") return "Month file";
  if (kind === "transfers") return "Transfers to self";
  return "Centre statement";
}

function accountantMonths(book: LedgerData, months: string[], today: string): string[] {
  return months.filter((month) => {
    if (today && month > today.slice(0, 7)) return false;
    const row = accountantFigures(book, month, today);
    if (row.snap.collection || row.expenses || row.bad || row.snap.selfExpense) return true;
    if ((book.salaryPaid ?? []).some((item) => item.confirmed && item.month === month && ((item.basic || 0) > 0 || (item.incentive || 0) > 0))) return true;
    if (today && month === today.slice(0, 7)) return true;
    return book.leaves.some((mark) => mark.date.startsWith(month));
  });
}

function badCreditLines(book: LedgerData, month: string) {
  return (book.expenseLines ?? []).filter((line) => line.month === month && line.category === "bad");
}

function accountantFigures(book: LedgerData, month: string, today: string) {
  const snap = centreSnapshot(
    book.employees,
    book.days,
    book.perfOverrides,
    book.leaves,
    book.holidays,
    book.expenses,
    book.lyOverrides,
    month,
    book.deductLwp,
    today,
    book.payouts ?? [],
    book.salaryPaid ?? [],
    book.expenseLines ?? [],
  );
  const people = staffMonthRows(
    book.employees,
    book.days,
    book.perfOverrides,
    book.leaves,
    book.holidays,
    month,
    snap.collection,
    book.deductLwp,
    today,
    book.salaryPaid ?? [],
  );
  const badLines = badCreditLines(book, month);
  const bad = badLines.reduce((sum, line) => sum + (line.amount || 0), 0);
  const expenses = Math.max(0, snap.expense - bad);
  return { snap, people, badLines, bad, expenses };
}

function accountantSheets(book: LedgerData, month: string, today: string): Sheet[] {
  const { snap, people, badLines, bad, expenses } = accountantFigures(book, month, today);
  const bills = (book.expenseLines ?? []).filter((line) => line.month === month && line.category !== "bad" && line.category !== "self");
  const paidOut = (book.payouts ?? []).filter((item) => item.date.startsWith(month) && item.category !== "personal");
  const earlier = Object.entries(book.expenses[month] ?? {}).filter(([, amount]) => amount > 0);
  const categoryName = (id: string) => book.categories.find((item) => item.id === id)?.name ?? id;
  return [
    {
      name: "Summary",
      rows: [
        ["Particular", "Amount"],
        ["Collection", snap.collection],
        ["Expenses", expenses],
        ["Bad credit", bad],
        ["Salary paid", snap.salary],
        ["Margin", snap.margin],
        ["Self expenses, kept in margin", snap.selfExpense],
      ],
    },
    {
      name: "Expenses",
      rows: [
        ["Description", "Category", "Amount"],
        ...bills.map((line) => [line.name, expenseKindLabel(line.category), line.amount]),
        ...paidOut.map((item) => [item.note || payoutLabel(item.category), payoutLabel(item.category), item.amount]),
        ...earlier.map(([id, amount]) => [categoryName(id), "Expense", amount]),
        ["Total", "", expenses],
      ],
    },
    {
      name: "Bad credit",
      rows: [
        ["Customer", "Amount"],
        ...badLines.map((line) => [line.name.replace(/^Bad credit · /, ""), line.amount]),
        ["Total", bad],
      ],
    },
    {
      name: "Salary",
      rows: [
        ["Staff", "Basic", "Incentive", "Total", "Source"],
        ...people.map((row) => {
          const saved = (book.salaryPaid ?? []).some((item) => item.confirmed && item.employeeId === row.employee.id && item.month === month);
          return [row.employee.name, row.pay.basicPayable, row.pay.incentive, row.pay.gross, saved ? "Final salary saved" : "Calculated"];
        }),
        ["Total", "", "", snap.salary, ""],
      ],
    },
  ];
}

function accountantYearSheets(book: LedgerData, months: string[], today: string, yearLabel: string): Sheet[] {
  const rows = accountantMonths(book, months, today).map((month) => ({ month, ...accountantFigures(book, month, today) }));
  const total = rows.reduce(
    (sum, row) => ({
      collection: sum.collection + row.snap.collection,
      expenses: sum.expenses + row.expenses,
      bad: sum.bad + row.bad,
      salary: sum.salary + row.snap.salary,
      margin: sum.margin + row.snap.margin,
      self: sum.self + row.snap.selfExpense,
    }),
    { collection: 0, expenses: 0, bad: 0, salary: 0, margin: 0, self: 0 },
  );
  const line = (month: string, row: ReturnType<typeof accountantFigures>) =>
    [formatMonthShort(month), row.snap.collection, row.expenses, row.bad, row.snap.salary, row.snap.margin, row.snap.selfExpense] as (string | number)[];
  return [
    {
      name: "Year",
      rows: [
        ["Month", "Collection", "Expenses", "Bad credit", "Salary paid", "Margin", "Self expenses"],
        ...rows.map((row) => line(row.month, row)),
        ["Total", total.collection, total.expenses, total.bad, total.salary, total.margin, total.self],
      ],
    },
    {
      name: "Expenses",
      rows: [
        ["Month", "Description", "Category", "Amount"],
        ...rows.flatMap((row) => expenseRows(book, row.month).map((item) => [formatMonthShort(row.month), ...item])),
        ["Total", "", "", total.expenses],
      ],
    },
    {
      name: "Bad credit",
      rows: [
        ["Month", "Customer", "Amount"],
        ...rows.flatMap((row) => row.badLines.map((item) => [formatMonthShort(row.month), item.name.replace(/^Bad credit · /, ""), item.amount])),
        ["Total", "", total.bad],
      ],
    },
    {
      name: "Salary",
      rows: [
        ["Month", "Staff", "Basic", "Incentive", "Total", "Source"],
        ...rows.flatMap((row) =>
          row.people.map((person) => {
            const saved = (book.salaryPaid ?? []).some((item) => item.confirmed && item.employeeId === person.employee.id && item.month === row.month);
            return [formatMonthShort(row.month), person.employee.name, person.pay.basicPayable, person.pay.incentive, person.pay.gross, saved ? "Final salary saved" : "Calculated"];
          }),
        ),
        ["Total", "", "", "", total.salary, ""],
      ],
    },
  ];
}

function expenseRows(book: LedgerData, month: string): (string | number)[][] {
  const bills = (book.expenseLines ?? []).filter((line) => line.month === month && line.category !== "bad" && line.category !== "self");
  const paidOut = (book.payouts ?? []).filter((item) => item.date.startsWith(month) && item.category !== "personal");
  const earlier = Object.entries(book.expenses[month] ?? {}).filter(([, amount]) => amount > 0);
  const categoryName = (id: string) => book.categories.find((item) => item.id === id)?.name ?? id;
  return [
    ...bills.map((line) => [line.name, expenseKindLabel(line.category), line.amount]),
    ...paidOut.map((item) => [item.note || payoutLabel(item.category), payoutLabel(item.category), item.amount]),
    ...earlier.map(([id, amount]) => [categoryName(id), "Expense", amount]),
  ];
}

function AccountantFile({
  book,
  month,
  months,
  year,
  yearLabel,
  onMonth,
  onYear,
}: {
  book: LedgerData;
  month: string;
  months: string[];
  year: boolean;
  yearLabel: string;
  onMonth: (month: string) => void;
  onYear: (year: boolean) => void;
}) {
  const today = useTodayKey() || "";
  const { snap, people, badLines, bad, expenses } = accountantFigures(book, month, today);
  const yearRows = accountantMonths(book, months, today).map((item) => ({ month: item, ...accountantFigures(book, item, today) }));
  const yearTotal = yearRows.reduce(
    (sum, row) => ({
      collection: sum.collection + row.snap.collection,
      expenses: sum.expenses + row.expenses,
      bad: sum.bad + row.bad,
      salary: sum.salary + row.snap.salary,
      margin: sum.margin + row.snap.margin,
    }),
    { collection: 0, expenses: 0, bad: 0, salary: 0, margin: 0 },
  );
  return (
    <section className="rounded-xl border border-line bg-surface p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl">{year ? "Financial year" : "Month file"}</h2>
          <p className="mt-1 text-sm text-muted">Same figures as the centre. Nothing here is calculated a second way.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex rounded-sm border border-line">
            <button type="button" className={cn("h-11 px-4 text-sm", !year ? "bg-accent font-medium text-accent-ink" : "bg-bg")} onClick={() => onYear(false)}>
              Month
            </button>
            <button type="button" className={cn("h-11 px-4 text-sm", year ? "bg-accent font-medium text-accent-ink" : "bg-bg")} onClick={() => onYear(true)}>
              Financial year
            </button>
          </div>
          {year ? (
            <p className="grid h-11 place-items-center px-2 text-sm font-medium">{yearLabel}</p>
          ) : (
            <label className="text-sm">
              <span className="sr-only">Month</span>
              <select
                aria-label="Accountant month"
                className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
                value={month}
                onChange={(event) => onMonth(event.target.value)}
              >
                {months.map((item) => (
                  <option key={item} value={item}>
                    {formatMonthShort(item)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>
      {year ? (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead>
              <tr className="border-b border-line text-xs tracking-widest text-faint">
                <th className="py-2 pr-3 font-semibold">MONTH</th>
                <th className="py-2 pr-3 font-semibold">COLLECTION</th>
                <th className="py-2 pr-3 font-semibold">EXPENSES</th>
                <th className="py-2 pr-3 font-semibold">BAD CREDIT</th>
                <th className="py-2 pr-3 font-semibold">SALARY</th>
                <th className="py-2 font-semibold">MARGIN</th>
              </tr>
            </thead>
            <tbody>
              {yearRows.map((row) => (
                <tr key={row.month} className="border-b border-line">
                  <td className="py-2 pr-3">{formatMonthShort(row.month)}</td>
                  <td className="py-2 pr-3 tabular-nums">{inr(row.snap.collection)}</td>
                  <td className="py-2 pr-3 tabular-nums">{inr(row.expenses)}</td>
                  <td className="py-2 pr-3 tabular-nums">{inr(row.bad)}</td>
                  <td className="py-2 pr-3 tabular-nums">{inr(row.snap.salary)}</td>
                  <td className="py-2 tabular-nums">{inr(row.snap.margin)}</td>
                </tr>
              ))}
              <tr>
                <td className="py-2 pr-3 font-medium">Total</td>
                <td className="py-2 pr-3 font-medium tabular-nums">{inr(yearTotal.collection)}</td>
                <td className="py-2 pr-3 font-medium tabular-nums">{inr(yearTotal.expenses)}</td>
                <td className="py-2 pr-3 font-medium tabular-nums">{inr(yearTotal.bad)}</td>
                <td className="py-2 pr-3 font-medium tabular-nums">{inr(yearTotal.salary)}</td>
                <td className="py-2 font-medium tabular-nums">{inr(yearTotal.margin)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <FileTile label="Collection" value={snap.collection} />
            <FileTile label="Expenses" value={expenses} />
            <FileTile label="Bad credit" value={bad} />
            <FileTile label="Salary paid" value={snap.salary} />
            <FileTile label="Margin" value={snap.margin} />
            <FileTile label="Self expenses" value={snap.selfExpense} note="Kept in the margin" />
          </div>
          <h3 className="mt-6 font-display text-xl">Salary</h3>
          <ul className="mt-2 divide-y divide-line">
            {people.map((row) => {
              const saved = (book.salaryPaid ?? []).some((item) => item.confirmed && item.employeeId === row.employee.id && item.month === month);
              return (
                <li key={row.employee.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span>
                    {row.employee.name}
                    <span className="mt-0.5 block text-xs text-faint">{saved ? "Final salary saved" : "Calculated, not yet saved"}</span>
                  </span>
                  <span className="tabular-nums">{inr(row.pay.gross)}</span>
                </li>
              );
            })}
          </ul>
          {badLines.length > 0 ? (
            <>
              <h3 className="mt-6 font-display text-xl">Bad credit</h3>
              <ul className="mt-2 divide-y divide-line">
                {badLines.map((line) => (
                  <li key={line.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <span>{line.name.replace(/^Bad credit · /, "")}</span>
                    <span className="tabular-nums">{inr(line.amount)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
      <p className="mt-4 text-sm text-muted">Use Excel above to download {year ? "this financial year" : "this month"}. The year arrows change the financial year. Margin is collection minus expenses, bad credit, and salary.</p>
    </section>
  );
}

function FileTile({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <div className="rounded-xl border border-line bg-bg p-4">
      <p className="text-xs font-semibold tracking-widest text-faint">{label.toUpperCase()}</p>
      <p className="mt-1 font-display text-3xl tabular-nums">{inr(value)}</p>
      {note ? <p className="mt-1 text-sm text-muted">{note}</p> : null}
    </div>
  );
}

async function buildReportWorkbook(
  kind: ReportKind,
  yearLabel: string,
  logDate: string,
  shown: CentreSnapshot[],
  people: { month: string; rows: StaffMonthRow[] }[],
  book: LedgerData,
  accountMonth = "",
  asOf = "",
  accountYear = false,
  accountMonths: string[] = [],
): Promise<{ name: string; sheets: Sheet[] }> {
  const safeYear = yearLabel.replace(/\s+/g, "");
  if (kind === "accountant") {
    if (accountYear) return { name: `Akshaya-${safeYear}-accounts.xlsx`, sheets: accountantYearSheets(book, accountMonths, asOf, yearLabel) };
    return { name: `Akshaya-${accountMonth}-accounts.xlsx`, sheets: accountantSheets(book, accountMonth, asOf) };
  }
  if (kind === "transfers") {
    const match = yearLabel.match(/(\d{4})/);
    const start = match ? Number(match[1]) : NaN;
    const months = Number.isFinite(start) ? fyMonths(start) : [];
    const lines = book.cashCloses
      .filter((item) => months.includes(item.date.slice(0, 7)) && (item.profitTaken ?? 0) > 0)
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    const added = book.cashCloses
      .filter((item) => months.includes(item.date.slice(0, 7)) && (item.cashIn ?? 0) > 0)
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    return {
      name: `Transfers-${safeYear}.xlsx`,
      sheets: [
        {
          name: "Transfers",
          rows: [
            ["Date", "Account", "Amount"],
            ...lines.map((item) => [formatDay(item.date), item.profitNote || "Own account", item.profitTaken ?? 0]),
            ["Total", "", lines.reduce((sum, item) => sum + (item.profitTaken ?? 0), 0)],
          ],
        },
        {
          name: "Cash in",
          rows: [
            ["Date", "From", "Amount"],
            ...added.map((item) => [formatDay(item.date), item.cashInNote || "Own bank", item.cashIn ?? 0]),
            ["Total", "", added.reduce((sum, item) => sum + (item.cashIn ?? 0), 0)],
          ],
        },
        {
          name: "Monthly",
          rows: [
            ["Month", "Transferred", "Cash in", "Difference"],
            ...months.map((month) => {
              const out = lines.filter((item) => item.date.startsWith(month)).reduce((sum, item) => sum + (item.profitTaken ?? 0), 0);
              const inn = added.filter((item) => item.date.startsWith(month)).reduce((sum, item) => sum + (item.cashIn ?? 0), 0);
              return [formatMonthShort(month), out, inn, out - inn];
            }).filter((row) => Number(row[1]) > 0 || Number(row[2]) > 0),
            [
              "Total",
              lines.reduce((sum, item) => sum + (item.profitTaken ?? 0), 0),
              added.reduce((sum, item) => sum + (item.cashIn ?? 0), 0),
              lines.reduce((sum, item) => sum + (item.profitTaken ?? 0), 0) - added.reduce((sum, item) => sum + (item.cashIn ?? 0), 0),
            ],
          ],
        },
      ],
    };
  }
  if (kind === "logins") {
    const rows = logDate ? await loginLog({ data: logDate }) : [];
    return {
      name: `Login-log-${logDate || "date"}.xlsx`,
      sheets: [
        {
          name: "Logins",
          rows: [
            ["Name", "Role", "Time", "Device", "Screen"],
            ...rows.map((row) => [
              row.name,
              row.role,
              new Date(row.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
              row.device,
              row.screen,
            ]),
          ],
        },
      ],
    };
  }
  if (kind === "staff") {
    const staff = staffInYear(people);
    const centre = shown.reduce((sum, row) => sum + row.collection, 0);
    return {
      name: `Staff-and-pay-${safeYear}.xlsx`,
      sheets: [
        {
          name: "Pay",
          rows: [
            ["Staff", "Collection", "Share", "Salary", "Salary %", "Incentive", "Total salary", "Unpaid days"],
            ...staff.map((employee) => {
              const mine = people.flatMap((month) => month.rows.filter((row) => row.employee.id === employee.id));
              const collection = mine.reduce((sum, row) => sum + row.collection, 0);
              const salary = mine.reduce((sum, row) => sum + row.pay.basicPayable, 0);
              const incentive = mine.reduce((sum, row) => sum + row.pay.incentive, 0);
              const lwp = mine.reduce((sum, row) => sum + row.pay.lwpDays, 0);
              return [employee.name, collection, centre > 0 ? pct((collection / centre) * 100) : "—", salary, collection > 0 ? pct((salary / collection) * 100) : "—", incentive, salary + incentive, lwp];
            }),
          ],
        },
        {
          name: "Monthly collection",
          rows: [
            ["Staff", ...shown.map((row) => formatMonthShort(row.month))],
            ...staff.map((employee) => [
              employee.name,
              ...people.map((month) => month.rows.find((row) => row.employee.id === employee.id)?.collection ?? 0),
            ]),
          ],
        },
      ],
    };
  }
  if (kind === "expenses") {
    const categories = book.categories.filter((category) =>
      shown.some((row) => (book.expenses[row.month]?.[category.id] ?? 0) > 0 || payoutTotal(book.payouts, row.month, category.id) > 0),
    );
    const months = shown.map((row) => formatMonthShort(row.month));
    const line = (label: string, values: number[]) => [label, ...values, values.reduce((sum, amount) => sum + amount, 0)];
    return {
      name: `Expenses-${safeYear}.xlsx`,
      sheets: [
        {
          name: "Expenses",
          rows: [
            ["Column", ...months, "Total"],
            ...categories.map((category) =>
              line(
                category.name,
                shown.map((row) => columnSpend(book, row.month, category.id)),
              ),
            ),
            ...(shown.some((row) => payoutTotal(book.payouts, row.month, "other") > 0)
              ? [line("Other", shown.map((row) => payoutTotal(book.payouts, row.month, "other")))]
              : []),
            line("Expenses", shown.map((row) => row.expense)),
            line("Self expenses (margin)", shown.map((row) => row.selfExpense)),
            line("Salary", shown.map((row) => row.basicPay)),
            line("Incentive", shown.map((row) => row.incentive)),
            line("Total salary", shown.map((row) => row.salary)),
            line("Total cost", shown.map((row) => row.expense + row.salary)),
            line("Margin", shown.map((row) => row.margin)),
          ],
        },
      ],
    };
  }
  if (kind === "leave") {
    const active = book.employees.filter((employee) => onLeaveReport(employee, shown, book));
    return {
      name: `Leave-${safeYear}.xlsx`,
      sheets: [
        {
          name: "Leave",
          rows: [
            ["Staff", ...shown.map((row) => formatMonthShort(row.month)), "Present", "Working", "Unpaid"],
            ...active.map((employee) => {
              const months = shown.map((row) =>
                employee.active || involved(employee.id, row.month, book)
                  ? recordedAttendance(book.days, book.leaves, employee.id, row.month, book.holidays)
                  : blankAttendance(),
              );
              const present = months.reduce((sum, item) => sum + item.present, 0);
              const working = months.reduce((sum, item) => sum + item.working, 0);
              const unpaid = months.reduce((sum, item) => sum + item.tally.LWP, 0);
              return [
                employee.name,
                ...months.map((item) => (item.working > 0 ? `${countLabel(item.present)}/${item.working}${leaveBits(item.tally) ? ` ${leaveBits(item.tally)}` : ""}` : leaveBits(item.tally) || "—")),
                countLabel(present),
                working,
                unpaid,
              ];
            }),
          ],
        },
      ],
    };
  }
  const totals = shown.reduce(
    (sum, row) => ({ collection: sum.collection + row.collection, expense: sum.expense + row.expense, salary: sum.salary + row.salary, margin: sum.margin + row.margin }),
    { collection: 0, expense: 0, salary: 0, margin: 0 },
  );
  const cost = totals.expense + totals.salary;
  const paired = shown.filter((row) => row.lastYear != null && row.collection > 0);
  const pairedLast = paired.reduce((sum, row) => sum + (row.lastYearCompared ?? 0), 0);
  const growth = paired.length > 0 ? paired.reduce((sum, row) => sum + row.collection, 0) - pairedLast : null;
  return {
    name: `Centre-statement-${safeYear}.xlsx`,
    sheets: [
      {
        name: "Centre",
        rows: [
          ["Month", "Net collection", "Expenses", "Total salary", "Total cost", "Margin", "Cost %", "Last year", "Growth", "Growth %"],
          ...shown.map((row) => {
            const totalCost = row.expense + row.salary;
            const started = row.collection > 0;
            return [
              formatMonthShort(row.month),
              row.collection,
              row.expense,
              row.salary,
              totalCost,
              row.margin,
              started ? pct((totalCost / row.collection) * 100) : "—",
              row.lastYearCompared ?? "—",
              started ? row.growth ?? 0 : "—",
              started ? pct(row.growthPct) : "—",
            ];
          }),
          ["Total", totals.collection, totals.expense, totals.salary, cost, totals.margin, totals.collection > 0 ? pct((cost / totals.collection) * 100) : "—", pairedLast > 0 ? pairedLast : "—", growth ?? "—", pct(pairedLast > 0 && growth != null ? (growth / pairedLast) * 100 : null)],
        ],
      },
    ],
  };
}

function isAppHost(ip: string) {
  const match = /^(\d+)\.(\d+)\./.exec(ip);
  if (!match) return false;
  const first = Number(match[1]);
  const second = Number(match[2]);
  return first === 8 && second >= 228 && second <= 237;
}

function LoginStatement({ date }: { date: string }) {
  const [rows, setRows] = useState<{ name: string; role: string; at: string; device: string; place: string; ip: string; screen: string }[]>([]);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!date) return;
    void loginLog({ data: date })
      .then((next) => {
        setRows(next);
        setNotice("");
      })
      .catch((error: unknown) => setNotice(error instanceof Error ? error.message : "The login log did not open."));
  }, [date]);
  return (
    <section className="rounded-xl border border-line bg-surface p-5">
      <h2 className="font-display text-2xl">{date ? formatDay(date) : "Pick a date"}</h2>
      {notice ? <p className="mt-2 text-sm text-muted">{notice}</p> : null}
      {rows.length === 0 && !notice ? <p className="mt-2 text-sm text-muted">No one signed in on this date.</p> : null}
      <ul className="mt-3 divide-y divide-line">
        {rows.map((row, index) => (
          <li key={`${row.at}-${index}`} className="flex items-start justify-between gap-3 py-3 text-sm">
            <span>
              <span className="font-medium">{row.name}</span>
              <span className="text-muted"> · {row.role}</span>
              {row.device || row.screen ? (
                <span className="mt-0.5 block text-xs text-muted">
                  {[row.device, row.screen ? `screen ${row.screen}` : ""].filter(Boolean).join(" · ")}
                </span>
              ) : null}
              {row.place && !isAppHost(row.ip) ? <span className="mt-0.5 block text-xs text-faint">{row.place}</span> : null}
            </span>
            <span className="shrink-0 tabular-nums text-muted">
              {new Date(row.at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function CentreStatement({ rows }: { rows: CentreSnapshot[] }) {
  const totals = rows.reduce(
    (sum, row) => ({
      collection: sum.collection + row.collection,
      expense: sum.expense + row.expense,
      salary: sum.salary + row.salary,
      margin: sum.margin + row.margin,
    }),
    { collection: 0, expense: 0, salary: 0, margin: 0 },
  );
  const cost = totals.expense + totals.salary;
  const paired = rows.filter((row) => row.lastYear != null && row.collection > 0);
  const pairedCollection = paired.reduce((sum, row) => sum + row.collection, 0);
  const pairedLast = paired.reduce((sum, row) => sum + (row.lastYearCompared ?? 0), 0);
  const growth = paired.length > 0 ? pairedCollection - pairedLast : null;
  const growthPct = pairedLast > 0 && growth != null ? (growth / pairedLast) * 100 : null;

  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full min-w-[58rem] text-left text-sm">
        <caption className="sr-only">Consolidated centre statement</caption>
        <thead className="text-xs tracking-wide text-faint">
          <tr className="border-b border-line">
            {["Month", "Net collection", "Expenses", "Total salary", "Total cost", "Margin", "Cost %", "Last year", "Growth", "Growth %"].map((head) => (
              <th key={head} className="px-3 py-3 font-medium whitespace-nowrap">
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const totalCost = row.expense + row.salary;
            const started = row.collection > 0;
            return (
              <tr key={row.month} className="border-b border-line">
                <th className="px-3 py-3 font-medium whitespace-nowrap">{formatMonthShort(row.month)}</th>
                <Cell>{inr(row.collection)}</Cell>
                <Cell>{inr(row.expense)}</Cell>
                <Cell>{inr(row.salary)}</Cell>
                <Cell>{inr(totalCost)}</Cell>
                <Cell tone={toneOf(row.margin)}>{inr(row.margin)}</Cell>
                <Cell>{started ? pct((totalCost / row.collection) * 100) : "—"}</Cell>
                <Cell>{row.lastYearCompared == null ? "—" : inr(row.lastYearCompared)}</Cell>
                <Cell tone={toneOf(row.growth)}>{started ? signedInr(row.growth) : "—"}</Cell>
                <Cell tone={toneOf(row.growthPct)}>{started ? pct(row.growthPct) : "—"}</Cell>
              </tr>
            );
          })}
          <tr className="bg-surface-2 font-medium">
            <th className="px-3 py-3">Total</th>
            <Cell>{inr(totals.collection)}</Cell>
            <Cell>{inr(totals.expense)}</Cell>
            <Cell>{inr(totals.salary)}</Cell>
            <Cell>{inr(cost)}</Cell>
            <Cell tone={toneOf(totals.margin)}>{inr(totals.margin)}</Cell>
            <Cell>{totals.collection > 0 ? pct((cost / totals.collection) * 100) : "—"}</Cell>
            <Cell>{pairedLast > 0 ? inr(pairedLast) : "—"}</Cell>
            <Cell tone={toneOf(growth)}>{signedInr(growth)}</Cell>
            <Cell tone={toneOf(growthPct)}>{pct(growthPct)}</Cell>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function StaffStatement({
  shown,
  people,
}: {
  shown: CentreSnapshot[];
  people: { month: string; rows: StaffMonthRow[] }[];
}) {
  const staff = staffInYear(people);
  const centre = shown.reduce((sum, row) => sum + row.collection, 0);

  return (
    <div className="grid gap-4">
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <caption className="sr-only">Staff collection and pay</caption>
          <thead className="text-xs tracking-wide text-faint">
            <tr className="border-b border-line">
              {["Staff", "Collection", "Share", "Salary", "Salary %", "Incentive", "Total salary", "Unpaid days"].map((head) => (
                <th key={head} className="px-3 py-3 font-medium whitespace-nowrap">
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {staff.map((employee) => {
              const mine = people.flatMap((month) => month.rows.filter((row) => row.employee.id === employee.id));
              const collection = mine.reduce((sum, row) => sum + row.collection, 0);
              const salary = mine.reduce((sum, row) => sum + row.pay.basicPayable, 0);
              const incentive = mine.reduce((sum, row) => sum + row.pay.incentive, 0);
              const lwp = mine.reduce((sum, row) => sum + row.pay.lwpDays, 0);
              return (
                <tr key={employee.id} className="border-b border-line last:border-0">
                  <th className="px-3 py-3 text-left font-medium">{employee.name}</th>
                  <Cell>{inr(collection)}</Cell>
                  <Cell>{pct(centre > 0 ? (collection / centre) * 100 : null)}</Cell>
                  <Cell>{inr(salary)}</Cell>
                  <Cell>{collection > 0 ? pct((salary / collection) * 100) : "—"}</Cell>
                  <Cell>{inr(incentive)}</Cell>
                  <Cell>{inr(salary + incentive)}</Cell>
                  <Cell>{String(lwp)}</Cell>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Monthly collection by staff</caption>
          <thead className="text-xs tracking-wide text-faint">
            <tr className="border-b border-line">
              <th className="sticky left-0 bg-surface px-3 py-3 font-medium">Collection</th>
              {shown.map((row) => (
                <th key={row.month} className="px-3 py-3 font-medium whitespace-nowrap">
                  {formatMonthShort(row.month)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {staff.map((employee) => (
              <tr key={employee.id} className="border-b border-line last:border-0">
                <th className="sticky left-0 bg-surface px-3 py-3 text-left font-medium">{employee.name}</th>
                {people.map((month) => {
                  const hit = month.rows.find((row) => row.employee.id === employee.id);
                  return <Cell key={month.month}>{hit && hit.collection > 0 ? inr(hit.collection) : "—"}</Cell>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ExpenseStatement({ shown }: { shown: CentreSnapshot[] }) {
  const book = useLedger();
  const categories = book.categories.filter((category) =>
    shown.some((row) => (book.expenses[row.month]?.[category.id] ?? 0) > 0 || payoutTotal(book.payouts, row.month, category.id) > 0),
  );
  const centre = shown.reduce((sum, row) => sum + row.collection, 0);
  const expense = shown.reduce((sum, row) => sum + row.expense, 0);
  const salary = shown.reduce((sum, row) => sum + row.salary, 0);

  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Consolidated expenses</caption>
        <thead className="text-xs tracking-wide text-faint">
          <tr className="border-b border-line">
            <th className="sticky left-0 bg-surface px-3 py-3 font-medium">Column</th>
            {shown.map((row) => (
              <th key={row.month} className="px-3 py-3 font-medium whitespace-nowrap">
                {formatMonthShort(row.month)}
              </th>
            ))}
            <th className="px-3 py-3 font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {categories.map((category) => {
            const amounts = shown.map((row) => columnSpend(book, row.month, category.id));
            const total = amounts.reduce((sum, amount) => sum + amount, 0);
            return (
              <tr key={category.id} className="border-b border-line">
                <th className="sticky left-0 bg-surface px-3 py-3 text-left font-medium whitespace-nowrap">{category.name}</th>
                {amounts.map((amount, index) => (
                  <Cell key={shown[index]?.month ?? index}>{amount > 0 ? inr(amount) : "—"}</Cell>
                ))}
                <Cell>{total > 0 ? inr(total) : "—"}</Cell>
              </tr>
            );
          })}
          {shown.some((row) => payoutTotal(book.payouts, row.month, "other") > 0) ? (
            <tr className="border-b border-line">
              <th className="sticky left-0 bg-surface px-3 py-3 text-left font-medium whitespace-nowrap">Other</th>
              {shown.map((row) => {
                const amount = payoutTotal(book.payouts, row.month, "other");
                return <Cell key={row.month}>{amount > 0 ? inr(amount) : "—"}</Cell>;
              })}
              <Cell>{inr(shown.reduce((sum, row) => sum + payoutTotal(book.payouts, row.month, "other"), 0))}</Cell>
            </tr>
          ) : null}
          <tr className="border-b border-line bg-surface-2 font-medium">
            <th className="sticky left-0 bg-surface-2 px-3 py-3 text-left">Expenses</th>
            {shown.map((row) => (
              <Cell key={row.month}>{inr(row.expense)}</Cell>
            ))}
            <Cell>{inr(expense)}</Cell>
          </tr>
          <tr className="border-b border-line">
            <th className="sticky left-0 bg-surface px-3 py-3 text-left font-medium">Self expenses, in margin</th>
            {shown.map((row) => (
              <Cell key={row.month}>{row.selfExpense > 0 ? inr(row.selfExpense) : "—"}</Cell>
            ))}
            <Cell>{inr(shown.reduce((sum, row) => sum + row.selfExpense, 0))}</Cell>
          </tr>
          <tr className="border-b border-line">
            <th className="sticky left-0 bg-surface px-3 py-3 text-left font-medium">Salary</th>
            {shown.map((row) => (
              <Cell key={row.month}>{inr(row.basicPay)}</Cell>
            ))}
            <Cell>{inr(shown.reduce((sum, row) => sum + row.basicPay, 0))}</Cell>
          </tr>
          <tr className="border-b border-line">
            <th className="sticky left-0 bg-surface px-3 py-3 text-left font-medium">Incentive</th>
            {shown.map((row) => (
              <Cell key={row.month}>{inr(row.incentive)}</Cell>
            ))}
            <Cell>{inr(shown.reduce((sum, row) => sum + row.incentive, 0))}</Cell>
          </tr>
          <tr className="border-b border-line bg-surface-2 font-medium">
            <th className="sticky left-0 bg-surface-2 px-3 py-3 text-left">Total salary</th>
            {shown.map((row) => (
              <Cell key={row.month}>{inr(row.salary)}</Cell>
            ))}
            <Cell>{inr(salary)}</Cell>
          </tr>
          <tr className="border-b border-line">
            <th className="sticky left-0 bg-surface px-3 py-3 text-left font-medium">Total cost</th>
            {shown.map((row) => (
              <Cell key={row.month}>{inr(row.expense + row.salary)}</Cell>
            ))}
            <Cell>{inr(expense + salary)}</Cell>
          </tr>
          <tr>
            <th className="sticky left-0 bg-surface px-3 py-3 text-left font-medium">Margin</th>
            {shown.map((row) => (
              <Cell key={row.month} tone={toneOf(row.margin)}>
                {inr(row.margin)}
              </Cell>
            ))}
            <Cell tone={toneOf(centre - expense - salary)}>{inr(centre - expense - salary)}</Cell>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function LeaveStatement({ shown }: { shown: CentreSnapshot[] }) {
  const book = useLedger();
  const people = book.employees.filter((employee) => onLeaveReport(employee, shown, book));
  const rows = people.map((employee) => {
    const months = shown.map((row) =>
      employee.active || involved(employee.id, row.month, book)
        ? recordedAttendance(book.days, book.leaves, employee.id, row.month, book.holidays)
        : blankAttendance(),
    );
    const year = months.reduce(
      (sum, item) => ({
        present: sum.present + item.present,
        working: sum.working + item.working,
        unpaid: sum.unpaid + item.tally.LWP,
      }),
      { present: 0, working: 0, unpaid: 0 },
    );
    return { employee, months, year };
  });

  return (
    <div>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Present days and leave</caption>
          <thead className="text-xs tracking-wide text-faint">
            <tr className="border-b border-line">
              <th className="sticky left-0 bg-surface px-3 py-3 font-medium">Staff</th>
              {shown.map((row) => (
                <th key={row.month} className="px-3 py-3 font-medium whitespace-nowrap">
                  {formatMonthShort(row.month)}
                </th>
              ))}
              <th className="px-3 py-3 font-medium">Present</th>
              <th className="px-3 py-3 font-medium">Unpaid</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.employee.id} className="border-b border-line last:border-0">
                <th className="sticky left-0 bg-surface px-3 py-3 text-left font-medium">{row.employee.name}</th>
                {row.months.map((item, index) => (
                  <AttendanceCell key={shown[index]?.month ?? index} item={item} />
                ))}
                <Cell>{row.year.working > 0 ? `${countLabel(row.year.present)}/${row.year.working}` : "—"}</Cell>
                <Cell>{String(row.year.unpaid)}</Cell>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function AttendanceCell({ item }: { item: MonthAttendance }) {
  const codes = leaveBits(item.tally);
  if (item.working === 0) {
    return <td className="px-3 py-3 whitespace-nowrap text-muted">{codes || "—"}</td>;
  }
  return (
    <td className="px-3 py-3 whitespace-nowrap text-muted">
      <span className="tabular-nums text-ink">
        {countLabel(item.present)}/{item.working}
      </span>
      {codes ? <span className="mt-0.5 block text-xs text-faint">{codes}</span> : null}
    </td>
  );
}

function TransferStatement({
  fy,
  closes,
  anchor,
}: {
  fy: number;
  closes: { date: string; profitTaken?: number; profitNote?: string; cashIn?: number; cashInNote?: string }[];
  anchor: string;
}) {
  const months = fyMonths(fy);
  const summary = months
    .map((month) => {
      const rows = closes.filter((item) => item.date.startsWith(month));
      const out = rows.reduce((sum, item) => sum + (item.profitTaken ?? 0), 0);
      const inn = rows.reduce((sum, item) => sum + (item.cashIn ?? 0), 0);
      return { month, out, inn, diff: out - inn };
    })
    .filter((item) => item.out > 0 || item.inn > 0);
  const [picked, setPicked] = useState("");
  const openMonth = months.includes(picked) ? picked : (summary.find((item) => item.month === anchor)?.month ?? summary.at(-1)?.month ?? "");
  const days = closes
    .filter((item) => item.date.startsWith(openMonth) && ((item.profitTaken ?? 0) > 0 || (item.cashIn ?? 0) > 0))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const outTotal = summary.reduce((sum, item) => sum + item.out, 0);
  const inTotal = summary.reduce((sum, item) => sum + item.inn, 0);
  const diffTotal = outTotal - inTotal;
  if (summary.length === 0) return <p className="rounded-xl border border-line bg-surface p-5 text-sm text-muted">No transfer in {fyLabel(fy)}.</p>;
  return (
    <div className="grid gap-4">
      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-line bg-surface p-5">
          <p className="text-xs font-semibold tracking-widest text-faint">TRANSFERRED</p>
          <p className="mt-1 font-display text-3xl tabular-nums">{inr(outTotal)}</p>
        </div>
        <div className="rounded-xl border border-line bg-surface p-5">
          <p className="text-xs font-semibold tracking-widest text-faint">CASH IN</p>
          <p className="mt-1 font-display text-3xl tabular-nums">{inr(inTotal)}</p>
        </div>
        <div className="rounded-xl border border-line bg-surface p-5">
          <p className="text-xs font-semibold tracking-widest text-faint">DIFFERENCE</p>
          <p className="mt-1 font-display text-3xl tabular-nums">{inr(diffTotal)}</p>
        </div>
      </section>
      <section className="overflow-hidden rounded-xl border border-line bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="text-xs tracking-wide text-faint">
            <tr className="border-b border-line">
              <th className="px-4 py-3 font-medium">Month</th>
              <th className="px-4 py-3 text-right font-medium">Transferred</th>
              <th className="px-4 py-3 text-right font-medium">Cash in</th>
              <th className="px-4 py-3 text-right font-medium">Difference</th>
            </tr>
          </thead>
          <tbody>
            {summary.map((item) => (
              <tr
                key={item.month}
                className={cn("cursor-pointer border-b border-line last:border-0", item.month === openMonth && "bg-surface-2")}
                onClick={() => setPicked(item.month)}
              >
                <th className="px-4 py-3 text-left font-medium">{formatMonthShort(item.month)}</th>
                <td className="px-4 py-3 text-right tabular-nums">{item.out > 0 ? inr(item.out) : "—"}</td>
                <td className="px-4 py-3 text-right tabular-nums">{item.inn > 0 ? inr(item.inn) : "—"}</td>
                <td className="px-4 py-3 text-right tabular-nums">{inr(item.diff)}</td>
              </tr>
            ))}
            <tr className="border-t border-line font-medium">
              <th className="px-4 py-3 text-left">Total</th>
              <td className="px-4 py-3 text-right tabular-nums">{inr(outTotal)}</td>
              <td className="px-4 py-3 text-right tabular-nums">{inr(inTotal)}</td>
              <td className="px-4 py-3 text-right tabular-nums">{inr(diffTotal)}</td>
            </tr>
          </tbody>
        </table>
      </section>
      {openMonth ? (
        <section className="rounded-xl border border-line bg-surface p-5">
          <h2 className="font-medium">{formatMonthShort(openMonth)}</h2>
          <ul className="mt-2 divide-y divide-line">
            {days.map((item) => (
              <li key={item.date} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span>
                  {formatDay(item.date)}
                  {item.profitNote || item.cashInNote ? <span className="mt-0.5 block text-xs text-faint">{item.profitNote || item.cashInNote}</span> : null}
                </span>
                <span className="text-right tabular-nums">
                  {(item.profitTaken ?? 0) > 0 ? <span className="block">{inr(item.profitTaken ?? 0)}</span> : null}
                  {(item.cashIn ?? 0) > 0 ? <span className="block text-muted">In {inr(item.cashIn ?? 0)}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function leaveBits(tally: { CL: number; SL: number; LWP: number; HD: number }): string {
  const parts: string[] = [];
  if (tally.CL) parts.push(`${tally.CL} CL`);
  if (tally.SL) parts.push(`${tally.SL} SL`);
  if (tally.LWP) parts.push(`${tally.LWP} LWP`);
  if (tally.HD) parts.push(`${tally.HD} HD`);
  return parts.join(" · ");
}

function staffInYear(people: { rows: StaffMonthRow[] }[]): Employee[] {
  const seen = new Map<string, Employee>();
  for (const month of people) {
    for (const row of month.rows) seen.set(row.employee.id, row.employee);
  }
  return [...seen.values()];
}

function involved(id: string, month: string, book: LedgerData): boolean {
  if (book.leaves.some((mark) => mark.employeeId === id && mark.date.startsWith(month))) return true;
  if (employeeSplitSum(book.days, id, month) > 0) return true;
  return (book.perfOverrides ?? []).some((item) => item.employeeId === id && item.month === month && item.amount > 0);
}

function onLeaveReport(employee: Employee, shown: { month: string }[], book: LedgerData): boolean {
  if (employee.active) return true;
  return shown.some((row) => involved(employee.id, row.month, book));
}

function blankAttendance(): MonthAttendance {
  return { present: 0, working: 0, tally: { CL: 0, SL: 0, LWP: 0, HD: 0, WO: 0 } };
}

function countLabel(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function Cell({ children, tone = "ink" }: { children: string; tone?: "ink" | "good" | "bad" }) {
  return (
    <td className={cn("px-3 py-3 tabular-nums whitespace-nowrap", tone === "good" && "text-accent", tone === "bad" && "text-bad")}>
      {children}
    </td>
  );
}

function toneOf(value: number | null): "ink" | "good" | "bad" {
  if (value == null || value === 0) return "ink";
  return value > 0 ? "good" : "bad";
}
