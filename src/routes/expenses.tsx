import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { MonthBar } from "@/components/month-bar";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/confirm-button";
import { ResultDialog, type Result } from "@/components/result-dialog";
import { inr } from "@/lib/format";
import { expenseLineTotal, expenseTotal, monthCollection, payoutTotal, staffMonthRows } from "@/lib/ledger/calc";
import { formatDay, formatMonth } from "@/lib/ledger/dates";
import { EXPENSE_KINDS, expenseKindLabel, isSelfExpense, payoutLabel, type ExpenseLine } from "@/lib/ledger/types";
import { useLedger } from "@/lib/ledger/store";
import { readMonth } from "@/lib/search";
import { useResolvedMonth, useTodayKey } from "@/lib/use-today";

export const Route = createFileRoute("/expenses")({
  validateSearch: readMonth,
  component: ExpensesPage,
});

function ExpensesPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const month = useResolvedMonth(search.m ?? "");
  const today = useTodayKey();
  const book = useLedger();
  const [name, setName] = useState("");
  const [category, setCategory] = useState<string>(EXPENSE_KINDS[0].id);
  const [amount, setAmount] = useState("");
  const [editing, setEditing] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [open, setOpen] = useState<"paid" | "centre" | "self" | null>(null);
  const lines = (book.expenseLines ?? []).filter((line) => line.month === month);
  const operating = expenseLineTotal(book.expenseLines, month, "cost");
  const self = expenseLineTotal(book.expenseLines, month, "self") + payoutTotal(book.payouts, month, "personal");
  const earlier = expenseTotal(book.expenses, month);
  const closingPaid = payoutTotal(book.payouts, month);
  const expenses = operating + earlier + closingPaid;
  const collection = monthCollection(book.days, month);
  const payRows = staffMonthRows(
    book.employees,
    book.days,
    book.perfOverrides,
    book.leaves,
    book.holidays,
    month,
    collection,
    book.deductLwp,
    today,
    book.salaryPaid ?? [],
  );
  const salary = payRows.reduce((sum, item) => sum + item.pay.basicPayable + item.pay.incentive, 0);
  const margin = collection - expenses - salary;
  const centreLines = lines.filter((line) => !isSelfExpense(line.category));
  const selfLines = lines.filter((line) => isSelfExpense(line.category));
  const paidRows = (book.payouts ?? [])
    .filter((item) => item.date.startsWith(month) && item.category !== "personal")
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const selfPaid = (book.payouts ?? [])
    .filter((item) => item.date.startsWith(month) && item.category === "personal")
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const earlierRows = Object.entries(book.expenses?.[month] ?? {}).filter(([, amount]) => amount > 0);
  const toggle = (key: "paid" | "centre" | "self") => setOpen((current) => (current === key ? null : key));

  const save = () => {
    const what = name.trim().slice(0, 80);
    const rupees = Math.round(Number(amount));
    if (!what) {
      setResult({ ok: false, message: "Write what the expense is." });
      return;
    }
    if (!Number.isFinite(rupees) || rupees <= 0) {
      setResult({ ok: false, message: "Enter the amount." });
      return;
    }
    const line: ExpenseLine = {
      id: editing || crypto.randomUUID(),
      month,
      name: what,
      category,
      amount: rupees,
    };
    if (editing) book.updateExpenseLine(line);
    else book.addExpenseLine(line);
    setName("");
    setAmount("");
    setCategory(EXPENSE_KINDS[0].id);
    setEditing("");
    setResult({ ok: true, message: isSelfExpense(category) ? "Saved under margin. This is not a centre expense." : "Expense saved." });
  };

  return (
    <div>
      <PageHeader
        kicker="SPEND"
        title="Expenses"
        actions={
          <MonthBar
            month={month}
            onChange={(next) => {
              void navigate({ search: { m: next } });
            }}
          />
        }
      />

      <section className="grid gap-3 sm:grid-cols-3">
        <Tile label="Expenses" value={inr(expenses)} note="Centre costs only" onTap={() => toggle("centre")} />
        <Tile label="Self expenses" value={inr(self)} note="Counted as margin" onTap={() => toggle("self")} />
        <Tile label="Margin" value={collection > 0 ? inr(margin) : "—"} note="Collection − expenses − salary" />
      </section>
      <p className="mt-3 text-sm text-muted">This page changes the margin only. If the money left the drawer, enter it under Payments as well. Do not enter the same bill in both places.</p>

      <form
        className="mt-4 rounded-xl border border-line bg-surface p-4"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <h2 className="font-medium">{editing ? "Edit expense" : "Add an expense"}</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_9rem_auto]">
          <label className="block text-sm">
            <span className="mb-1 block text-muted">What</span>
            <input
              className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
              value={name}
              placeholder="Write the expense"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-muted">Category</span>
            <select
              className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            >
              {EXPENSE_KINDS.filter((item) => item.id !== "bad").map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-muted">Amount</span>
            <input
              inputMode="numeric"
              className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base tabular-nums outline-none focus:border-accent"
              value={amount}
              onChange={(event) => setAmount(event.target.value.replace(/[^\d]/g, "").slice(0, 8))}
            />
          </label>
          <div className="flex items-end gap-2">
            <Button type="submit">{editing ? "Save" : "Add"}</Button>
            {editing ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setEditing("");
                  setName("");
                  setAmount("");
                  setCategory(EXPENSE_KINDS[0].id);
                }}
              >
                Cancel
              </Button>
            ) : null}
          </div>
        </div>
        {isSelfExpense(category) ? <p className="mt-2 text-sm text-muted">Self expenses are your personal amount. They stay in the margin and are not a centre expense.</p> : null}
      </form>

      <section className="mt-4 overflow-hidden rounded-xl border border-line bg-surface">
        {lines.length === 0 ? <p className="p-5 text-sm text-muted">No expense entered for this month.</p> : null}
        {lines.length > 0 ? (
          <table className="w-full text-left text-sm">
            <thead className="text-xs tracking-wide text-faint">
              <tr className="border-b border-line">
                <th className="px-4 py-3 font-medium">What</th>
                <th className="px-4 py-3 font-medium">Category</th>
                <th className="px-4 py-3 text-right font-medium">Amount</th>
                <th className="px-4 py-3 text-right font-medium"> </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-3 font-medium">{line.name}</td>
                  <td className="px-4 py-3 text-muted">{isSelfExpense(line.category) ? "Self expenses · margin" : expenseKindLabel(line.category)}</td>
                  <td className="px-4 py-3 text-right text-base font-medium tabular-nums">{inr(line.amount)}</td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setEditing(line.id);
                          setName(line.name);
                          setCategory(line.category);
                          setAmount(String(line.amount));
                        }}
                      >
                        Edit
                      </Button>
                      <ConfirmButton
                        title={`Delete ${line.name}?`}
                        detail={`${inr(line.amount)}. This removes the expense line.`}
                        onConfirm={() => book.removeExpenseLine(line.id)}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>

      <section className="mt-4 rounded-xl border border-line bg-surface p-4 text-sm">
        <Row label="Salary" value={inr(salary)} />
        {earlier > 0 ? <Row label="Earlier monthly figures" value={inr(earlier)} /> : null}
        {closingPaid > 0 ? (
          <Row label="Paid at closing" value={inr(closingPaid)} onTap={() => toggle("paid")} open={open === "paid"} />
        ) : null}
        {open === "paid" ? (
          <Detail
            rows={paidRows.map((item) => ({
              id: item.id,
              date: formatDay(item.date),
              what: item.note || payoutLabel(item.category),
              amount: item.amount,
            }))}
          />
        ) : null}
        <Row label="Centre expenses" value={inr(expenses)} strong onTap={() => toggle("centre")} open={open === "centre"} />
        {open === "centre" ? (
          <Detail
            rows={[
              ...centreLines.map((line) => ({
                id: line.id,
                date: formatMonth(month),
                what: `${line.name} · ${expenseKindLabel(line.category)}`,
                amount: line.amount,
              })),
              ...paidRows.map((item) => ({
                id: `paid-${item.id}`,
                date: formatDay(item.date),
                what: item.note || payoutLabel(item.category),
                amount: item.amount,
              })),
              ...earlierRows.map(([id, amount]) => ({
                id: `earlier-${id}`,
                date: formatMonth(month),
                what: "Earlier monthly figure",
                amount,
              })),
            ]}
          />
        ) : null}
        <Row label="Self expenses, in margin" value={inr(self)} onTap={() => toggle("self")} open={open === "self"} />
        {open === "self" ? (
          <Detail
            rows={[
              ...selfLines.map((line) => ({
                id: line.id,
                date: formatMonth(month),
                what: line.name,
                amount: line.amount,
              })),
              ...selfPaid.map((item) => ({
                id: item.id,
                date: formatDay(item.date),
                what: item.note || "Personal expense",
                amount: item.amount,
              })),
            ]}
          />
        ) : null}
        <Row label="Margin" value={collection > 0 ? inr(margin) : "—"} strong />
      </section>
      <ResultDialog result={result} onClose={() => setResult(null)} />
    </div>
  );
}

function Tile({ label, value, note, onTap }: { label: string; value: string; note: string; onTap?: () => void }) {
  const body = (
    <>
      <p className="text-xs font-semibold tracking-widest text-faint">{label.toUpperCase()}</p>
      <p className="mt-1 font-display text-3xl tabular-nums">{value}</p>
      <p className="mt-1 text-sm text-muted">{note}</p>
    </>
  );
  if (!onTap) return <div className="rounded-xl border border-line bg-surface p-5">{body}</div>;
  return (
    <button type="button" className="rounded-xl border border-line bg-surface p-5 text-left" onClick={onTap}>
      {body}
    </button>
  );
}

function Row({
  label,
  value,
  strong = false,
  onTap,
  open = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
  onTap?: () => void;
  open?: boolean;
}) {
  const className = `flex w-full items-baseline justify-between gap-3 py-2 text-left ${strong ? "font-semibold" : ""}`;
  if (!onTap) {
    return (
      <div className={className}>
        <span>{label}</span>
        <span className="tabular-nums">{value}</span>
      </div>
    );
  }
  return (
    <button type="button" className={className} onClick={onTap} aria-expanded={open}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </button>
  );
}

function Detail({ rows }: { rows: { id: string; date: string; what: string; amount: number }[] }) {
  if (rows.length === 0) return <p className="pb-2 text-sm text-muted">Nothing entered.</p>;
  return (
    <ul className="mb-2 divide-y divide-line rounded-lg bg-bg px-3">
      {rows.map((row) => (
        <li key={row.id} className="flex items-baseline justify-between gap-3 py-2 text-sm">
          <span>
            <span className="text-muted">{row.date}</span>
            <span className="mx-2 text-faint">·</span>
            {row.what}
          </span>
          <span className="tabular-nums">{inr(row.amount)}</span>
        </li>
      ))}
    </ul>
  );
}
