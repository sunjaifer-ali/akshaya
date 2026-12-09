import { createFileRoute } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { ResultDialog, type Result } from "@/components/result-dialog";
import { MoneyField } from "@/components/money-field";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { inr } from "@/lib/format";
import {
  NOTE_ROWS,
  accountLines,
  cashInHand,
  checkClose,
  countStarted,
  emptyNotes,
  moneyInHand,
  previousClose,
} from "@/lib/ledger/cash";
import { addDays, formatDay, formatFull } from "@/lib/ledger/dates";
import { pushClose } from "@/lib/ledger/share";
import { myRole, closingDesk, addCentrePayout, listCentrePayouts, removeCentrePayout } from "@/lib/centre.functions";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { useLedger } from "@/lib/ledger/store";
import type { CashClose, CentrePayout, CreditGiven, CreditPayment, Employee } from "@/lib/ledger/types";
import { payoutKind, payoutLabel } from "@/lib/ledger/types";
import { readDate } from "@/lib/search";
import { useTodayKey } from "@/lib/use-today";
import { useEffect, useState, type ReactNode } from "react";
import { CREDIT_PAID_EVENT, CREDIT_PAID_KEY } from "@/lib/ledger/credit-link";
import { useRefresh } from "@/lib/use-refresh";

export const Route = createFileRoute("/closing")({
  validateSearch: readDate,
  component: ClosingPage,
});

function ClosingPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const today = useTodayKey();
  const date = search.d || today || "2026-10-05";
  const book = useLedger();
  const { user } = useCurrentUserState();
  const [role, setRole] = useState<"admin" | "employee" | "closer">("admin");
  const saved = book.cashCloses.find((item) => item.date === date);
  const accepted = Boolean(saved?.accepted);
  const locked = accepted && role !== "admin";
  const previous = previousClose(book.cashCloses, date);
  const [draft, setDraft] = useState<CashClose>(() => saved ?? blank(date, previous?.credits ?? 0));
  const [editing, setEditing] = useState(!saved || !countStarted(saved));
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [liveCredit, setLiveCredit] = useState<{ given: CreditGiven[]; paid: CreditPayment[]; unpaid: number } | null>(null);
  const [liveAdvance, setLiveAdvance] = useState<{ held: number; lastDate: string; lastHeld: number; received: number; used: number; served: number; refunded?: number; taken?: number; open: AdvanceLine[]; paid: AdvanceLine[]; tracked?: boolean } | null>(null);
  const [payouts, setPayouts] = useState<CentrePayout[]>([]);
  const [payAmount, setPayAmount] = useState<number | null>(null);
  const [payNote, setPayNote] = useState("");
  const [gpayByDate, setGpayByDate] = useState<Record<string, { amount: number; service: number; department: number; bank: number }>>({});
  const [moveByDate, setMoveByDate] = useState<Record<string, { credit: number; repaid: number; advanceIn: number; advanceServed: number }>>({});
  const [cashAmount, setCashAmount] = useState<number | null>(null);
  const [cashFrom, setCashFrom] = useState("");
  const [transferAmount, setTransferAmount] = useState<number | null>(null);
  const [transferAccount, setTransferAccount] = useState("");

  useEffect(() => {
    void myRole()
      .then((result) => setRole(result.role === "employee" || result.role === "closer" ? result.role : "admin"))
      .catch(() => setRole("admin"));
  }, []);

  useEffect(() => {
    if (!today || date !== today) return;
    const current = book.cashCloses.find((item) => item.date === date);
    if (!current || current.creditSeparate) return;
    const next = { ...current, creditSeparate: true };
    book.setCashClose(next);
    void pushClose(date, next).catch(() => undefined);
  }, [book, date, today]);

  useEffect(() => {
    const current = book.cashCloses.find((item) => item.date === date);
    const prev = previousClose(book.cashCloses, date);
    setDraft(current ?? blank(date, prev?.credits ?? 0, counterName(book.employees, user?.displayName)));
    setEditing(!current || !countStarted(current));
    setTransferAmount(null);
    setTransferAccount("");
    setCashAmount(null);
    setCashFrom("");
    setConfirmClear(false);
    // Only when the day changes. A shared save must not wipe the count being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  useEffect(() => {
    if (!saved) return;
    setDraft((current) => {
      if (current.date !== date) return current;
      if ((current.cashIn ?? 0) > 0 || (current.cashInNote ?? "").trim()) return current;
      if ((saved.cashIn ?? 0) <= 0 && !(saved.cashInNote ?? "").trim()) return current;
      return { ...current, cashIn: saved.cashIn ?? 0, cashInNote: saved.cashInNote ?? "" };
    });
  }, [date, saved]);

  useRefresh(() => {
    if (role !== "admin" && role !== "closer") return;
    return closingDesk({ data: date })
      .then((desk) => {
        setLiveCredit(desk.credit);
        setLiveAdvance(desk.advance);
        setPayouts(desk.payouts);
        const next: Record<string, { amount: number; service: number; department: number; bank: number }> = {};
        for (const line of desk.counter ?? []) next[line.date] = { amount: line.amount, service: line.personal, department: line.department, bank: line.bank };
        setGpayByDate(next);
        const moves: Record<string, { credit: number; repaid: number; advanceIn: number; advanceServed: number }> = {};
        for (const line of desk.movements ?? []) moves[line.date] = { credit: line.credit, repaid: line.repaid, advanceIn: line.advanceIn, advanceServed: line.advanceServed };
        setMoveByDate(moves);
      })
      .catch(() => undefined);
  }, 60000, [date, role]);

  useEffect(() => {
    if (role !== "admin" && role !== "closer") return;
    const reload = () => {
      void closingDesk({ data: date })
        .then((desk) => {
          setLiveCredit(desk.credit);
          setLiveAdvance(desk.advance);
          setPayouts(desk.payouts);
          const next: Record<string, { amount: number; service: number; department: number; bank: number }> = {};
          for (const line of desk.counter ?? []) next[line.date] = { amount: line.amount, service: line.personal, department: line.department, bank: line.bank };
          setGpayByDate(next);
          const moves: Record<string, { credit: number; repaid: number; advanceIn: number; advanceServed: number }> = {};
          for (const line of desk.movements ?? []) moves[line.date] = { credit: line.credit, repaid: line.repaid, advanceIn: line.advanceIn, advanceServed: line.advanceServed };
          setMoveByDate(moves);
        })
        .catch(() => undefined);
    };
    window.addEventListener(CREDIT_PAID_EVENT, reload);
    window.addEventListener("focus", reload);
    const onStore = (event: StorageEvent) => {
      if (event.key === CREDIT_PAID_KEY) reload();
    };
    window.addEventListener("storage", onStore);
    return () => {
      window.removeEventListener(CREDIT_PAID_EVENT, reload);
      window.removeEventListener("focus", reload);
      window.removeEventListener("storage", onStore);
    };
  }, [date, role]);

  const base = editing
    ? draft
    : {
        ...(saved ?? draft),
        cashIn: draft.cashIn,
        cashInNote: draft.cashInNote,
        cashIns: draft.cashIns,
        profitTaken: draft.profitTaken,
        profitNote: draft.profitNote,
        transfers: draft.transfers,
      };
  const separate = Boolean(saved?.creditSeparate) || !saved || Boolean(today && date >= today);
  const useLiveAdvance = Boolean(liveAdvance?.tracked);
  const row = {
    ...base,
    creditSeparate: separate,
    ...(liveCredit ? { creditGiven: liveCredit.given, creditPaid: liveCredit.paid, credits: liveCredit.unpaid } : {}),
    advanceHeld: useLiveAdvance ? liveAdvance!.held : (base.advanceHeld ?? 0),
    advanceServed: useLiveAdvance ? liveAdvance!.used : (base.advanceServed ?? 0),
    advanceRefunded: useLiveAdvance ? (liveAdvance!.refunded ?? 0) : (base.advanceRefunded ?? 0),
    advanceIn: useLiveAdvance ? liveAdvance!.received : base.advanceIn,
  };
  const closing = moneyInHand(row);
  const cash = cashInHand(row.notes);
  const counted = countStarted(row);
  const tallyReady = counted;
  const previewCloses = (tallyReady ? [...book.cashCloses.filter((item) => item.date !== date), row] : book.cashCloses).map((item) => {
    if (!useLiveAdvance || !liveAdvance) return item;
    if (item.date === date) return { ...item, advanceHeld: liveAdvance.held, advanceServed: liveAdvance.used, advanceRefunded: liveAdvance.refunded ?? 0 };
    if (liveAdvance.lastDate && item.date === liveAdvance.lastDate) return { ...item, advanceHeld: liveAdvance.lastHeld };
    return item;
  });
  const daysForClose = book.days.map((day) => {
    const live = gpayByDate[day.date];
    if (!live) return day;
    return { ...day, amount: live.amount, note: day.note.startsWith("Entered on the counter") ? day.note : "Entered on the counter", personalGpay: live.service, departmentGpay: live.department, bankDepartment: live.bank };
  });
  for (const [day, live] of Object.entries(gpayByDate)) {
    if (daysForClose.some((item) => item.date === day)) continue;
    daysForClose.push({ date: day, amount: live.amount, note: "Entered on the counter", splits: {}, personalGpay: live.service, departmentGpay: live.department, bankDepartment: live.bank });
  }
  const withMovements = (closes: CashClose[]) => {
    const map = new Map(closes.map((item) => [item.date, item]));
    for (const [day, move] of Object.entries(moveByDate)) {
      if (day === date) continue;
      const current = map.get(day) ?? blank(day);
      map.set(day, {
        ...current,
        creditGiven: move.credit > 0 ? [{ employeeId: "", customer: "", amount: move.credit }] : (current.creditGiven ?? []),
        creditPaid: move.repaid > 0 ? [{ name: "", amount: move.repaid }] : (current.creditPaid ?? []),
        advanceIn: move.advanceIn > 0 ? move.advanceIn : current.advanceIn,
        advanceServed: move.advanceServed > 0 ? move.advanceServed : current.advanceServed,
      });
    }
    return [...map.values()];
  };
  const check = checkClose(row, withMovements(previewCloses), daysForClose, book.holidays, payouts);
  const lined = book.cashCloses.map((item) => {
    if (item.date === date) return { ...item, creditSeparate: separate, profitTaken: row.profitTaken, profitNote: row.profitNote, cashIn: row.cashIn, cashInNote: row.cashInNote, advanceHeld: row.advanceHeld, advanceServed: row.advanceServed, advanceRefunded: row.advanceRefunded };
    if (liveAdvance?.tracked && liveAdvance.lastDate && item.date === liveAdvance.lastDate) return { ...item, advanceHeld: liveAdvance.lastHeld };
    return item;
  });
  const lines = accountLines(lined, daysForClose, book.holidays, payouts);
  const monthLines = lines.filter((line) => line.date.slice(0, 7) === date.slice(0, 7));
  const shorts = monthLines.filter((line) => line.unfixed < 0);
  const excesses = monthLines.filter((line) => line.unfixed > 0);
  const shortTotal = shorts.reduce((sum, line) => sum + -line.unfixed, 0);
  const excessTotal = excesses.reduce((sum, line) => sum + line.unfixed, 0);
  const go = (next: string) => {
    void navigate({ search: { d: next } });
  };
  const patch = (next: Partial<CashClose>) => {
    setDraft((current) => ({ ...current, ...next, date }));
  };
  const cashLines = cashEntries(saved);
  const transferLines = transferEntries(saved);
  const remember = (movement: Partial<CashClose>, ok: string) => {
    const existing = book.cashCloses.find((item) => item.date === date);
    const next: CashClose = {
      ...(existing ?? blank(date)),
      ...movement,
      date,
      accepted: existing?.accepted ?? false,
      notes: existing?.notes ?? emptyNotes(),
      eDistrict: existing?.eDistrict ?? 0,
      csc: existing?.csc ?? 0,
      bank: existing?.bank ?? 0,
    };
    book.setCashClose(next);
    setDraft((current) => ({
      ...current,
      ...movement,
      date,
      notes: current.notes,
      eDistrict: current.eDistrict,
      csc: current.csc,
      bank: current.bank,
    }));
    if (!countStarted(next)) setEditing(true);
    setResult({ ok: true, message: ok });
    void pushClose(date, next).catch((error: unknown) => {
      setResult({ ok: false, message: error instanceof Error ? error.message : "Saved on this browser, but not shared." });
    });
  };

  return (
    <div className="report-sheet mx-auto max-w-xl">
      <PageHeader
        kicker="CLOSING"
        title="Daily closing"
        actions={
          <div className="no-print flex items-center gap-2">
            <Button variant="secondary" size="icon" aria-label="Previous day" onClick={() => go(addDays(date, -1))}>
              <ChevronLeft className="size-4" />
            </Button>
            <input
              type="date"
              aria-label="Closing date"
              className="h-11 rounded-sm border border-line bg-bg px-3 text-base text-ink outline-none focus:border-accent"
              value={date}
              onChange={(event) => {
                if (event.target.value) go(event.target.value);
              }}
            />
            <Button variant="secondary" size="icon" aria-label="Next day" onClick={() => go(addDays(date, 1))}>
              <ChevronRight className="size-4" />
            </Button>
          </div>
        }
      />

      <p className="mb-4 text-sm text-muted">
        {formatFull(date)}
        {saved && countStarted(saved) && !editing ? (saved.draft ? " · Draft" : " · Saved") : ""}
        {saved && countStarted(saved) && !saved.draft ? ` · Closed by ${row.countedBy || "Admin"}` : ""}
        {accepted ? " · Accepted" : ""}
      </p>

      {role === "admin" ? (
        <section className="mx-auto mt-3 max-w-lg rounded-xl border border-line bg-surface px-3 py-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-medium">Cash in</h2>
            <p className="text-sm tabular-nums">{inr(cashLines.reduce((sum, item) => sum + item.amount, 0))}</p>
          </div>
          {cashLines.length > 0 ? (
            <ul className="mt-2 divide-y divide-line">
              {cashLines.map((item, index) => (
                <li key={`${item.note}-${item.amount}-${index}`} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                  <span>
                    {inr(item.amount)}
                    {item.note ? <span className="text-muted"> · {item.note}</span> : null}
                  </span>
                  {locked ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        const lines = cashLines.filter((_, itemIndex) => itemIndex !== index);
                        remember(
                          { cashIns: lines, cashIn: lines.reduce((sum, line) => sum + line.amount, 0), cashInNote: lines.map((line) => line.note).filter(Boolean).join(", ").slice(0, 80) },
                          "Cash in removed.",
                        );
                      }}
                    >
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          {locked ? null : (
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <div className="w-32">
                <MoneyField label="Cash in amount" value={cashAmount} onChange={setCashAmount} />
              </div>
              <input
                aria-label="Cash in from"
                className="h-11 min-w-32 flex-1 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
                value={cashFrom}
                placeholder="From"
                onChange={(event) => setCashFrom(event.target.value.slice(0, 80))}
              />
              <Button
                onClick={() => {
                  const amount = cashAmount ?? 0;
                  if (amount <= 0) {
                    setResult({ ok: false, message: "Enter the cash in amount." });
                    return;
                  }
                  const lines = [...cashLines, { amount, note: cashFrom.trim() }];
                  remember(
                    { cashIns: lines, cashIn: lines.reduce((sum, line) => sum + line.amount, 0), cashInNote: lines.map((line) => line.note).filter(Boolean).join(", ").slice(0, 80) },
                    "Cash in saved.",
                  );
                  setCashAmount(null);
                  setCashFrom("");
                }}
              >
                Add
              </Button>
            </div>
          )}
        </section>
      ) : null}

      {role === "admin" ? (
        <section className="mx-auto mt-2 max-w-lg rounded-xl border border-line bg-surface px-3 py-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-medium">Transfer to self</h2>
            <p className="text-sm tabular-nums">{inr(transferLines.reduce((sum, item) => sum + item.amount, 0))}</p>
          </div>
          {transferLines.length > 0 ? (
            <ul className="mt-2 divide-y divide-line">
              {transferLines.map((item, index) => (
                <li key={`${item.note}-${item.amount}-${index}`} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                  <span>
                    {inr(item.amount)}
                    {item.note ? <span className="text-muted"> · {item.note}</span> : null}
                  </span>
                  {locked ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        const lines = transferLines.filter((_, itemIndex) => itemIndex !== index);
                        remember(transferPatch(lines), "Transfer removed.");
                      }}
                    >
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          {locked ? null : (
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <div className="w-32">
                <MoneyField label="Amount transferred" value={transferAmount} onChange={setTransferAmount} />
              </div>
              <input
                aria-label="Transfer account"
                className="h-11 min-w-32 flex-1 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
                value={transferAccount}
                placeholder="Account"
                onChange={(event) => setTransferAccount(event.target.value.slice(0, 80))}
              />
              <Button
                onClick={() => {
                  const amount = transferAmount ?? 0;
                  if (amount <= 0) {
                    setResult({ ok: false, message: "Enter the amount transferred." });
                    return;
                  }
                  remember(transferPatch([...transferLines, { amount, note: transferAccount.trim() }]), "Transfer saved.");
                  setTransferAmount(null);
                  setTransferAccount("");
                }}
              >
                Add
              </Button>
            </div>
          )}
        </section>
      ) : null}
      <section className="mx-auto max-w-lg rounded-xl border border-line bg-surface p-4">
        <h2 className="text-center font-medium">Notes</h2>
        <div className="mt-3 grid grid-flow-col grid-rows-3 gap-x-4 gap-y-2">
          {NOTE_ROWS.map((note) => {
            const count = row.notes[note.key];
            return (
              <label key={note.key} className="flex items-center gap-2">
                <span className="w-9 shrink-0 text-sm font-medium">{note.face}×</span>
                <input
                  aria-label={`${note.face} rupee notes`}
                  inputMode="numeric"
                  className="h-12 w-16 rounded-sm border border-line bg-bg px-2 text-base tabular-nums outline-none focus:border-accent"
                  value={count ? String(count) : ""}
                  placeholder="0"
                  readOnly={!editing}
                  onChange={(event) => {
                    const digits = event.target.value.replace(/[^\d]/g, "");
                    patch({ notes: { ...row.notes, [note.key]: digits ? Number(digits) : 0 } });
                  }}
                />
                <span className="ml-auto text-sm tabular-nums text-muted">{inr(note.face * count)}</span>
              </label>
            );
          })}
        </div>
        <p className="mt-3 flex justify-between border-t border-line pt-3 text-sm">
          <span className="text-muted">Cash in hand</span>
          <span className="font-medium tabular-nums">{inr(cash)}</span>
        </p>
      </section>

      <section className="mx-auto mt-3 max-w-lg rounded-xl border border-line bg-surface p-4">
        <h2 className="text-center font-medium">Other balances</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="E-district wallet">
          <MoneyField label="E-district wallet" value={row.eDistrict} disabled={!editing} onChange={(amount) => patch({ eDistrict: amount ?? 0 })} />
        </Field>
        <Field label="CSC wallet">
          <MoneyField label="CSC wallet" value={row.csc} disabled={!editing} onChange={(amount) => patch({ csc: amount ?? 0 })} />
        </Field>
        <Field label="Bank balance">
          <MoneyField label="Bank balance" value={row.bank} disabled={!editing} onChange={(amount) => patch({ bank: amount ?? 0 })} />
        </Field>
        </div>
      </section>


      <PaidOut
        date={date}
        rows={payouts.filter((item) => item.date === date)}
        amount={payAmount}
        note={payNote}
        onAmount={setPayAmount}
        onNote={setPayNote}
        onSaved={(message) => setResult({ ok: true, message })}
        onFailed={(message) => setResult({ ok: false, message })}
        onReload={() => {
          void listCentrePayouts({ data: date }).then((desk) => setPayouts(desk.rows)).catch(() => undefined);
        }}
        locked={locked}
      />

      <section className="mx-auto mt-3 max-w-lg rounded-xl border border-line bg-surface p-4 text-center">
        <h2 className="font-medium">Total closing</h2>
        <p className="mt-1 font-display text-3xl tabular-nums">{inr(closing)}</p>
        <ClosingParts cash={cash} wallets={row.eDistrict + row.csc} bank={row.bank} />
      </section>

      <CheckCard check={check} fixed={row.fixed} locked={!editing} hold={!tallyReady} onFixed={(fixed) => patch({ fixed })} />

      {shorts.length + excesses.length > 0 ? (
        <details className="short-report mx-auto mt-3 max-w-lg rounded-xl border border-line bg-surface p-4">
          <summary className="cursor-pointer text-sm font-medium">Open days</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <AccountList title="Short" lines={shorts} onOpen={go} />
            <AccountList title="Excess" lines={excesses} onOpen={go} />
          </div>
        </details>
      ) : null}

      <section className="mx-auto mt-3 grid max-w-lg gap-3 sm:grid-cols-2">
        <AccountTile label="Short" count={shorts.length} total={shortTotal} tone="bad" />
        <AccountTile label="Excess" count={excesses.length} total={excessTotal} tone="warn" />
      </section>

      <div className="no-print mx-auto mt-3 flex max-w-lg flex-wrap justify-center gap-2 rounded-xl border border-line bg-surface p-3">
        {locked ? (
          <p className="text-sm text-muted">Accepted. Only the admin can change this closing.</p>
        ) : editing ? (
          <Button
            onClick={() => {
              const closer = user?.displayName?.trim() || "Admin";
              const next = { ...row, date, countedBy: closer, accepted: role === "admin" ? Boolean(saved?.accepted) : false, draft: false };
              book.setCashClose(next);
              setDraft(next);
              setEditing(countStarted(next) ? false : true);
              setResult({ ok: true, message: `Closing for ${formatDay(date)} successfully saved.` });
              void pushClose(date, next).catch((error: unknown) => {
                setResult({ ok: false, message: error instanceof Error ? error.message : "Saved on this browser, but not shared." });
              });
            }}
          >
            Save
          </Button>
        ) : (
          <Button
            onClick={() => {
              setDraft(saved ?? blank(date, 0, counterName(book.employees, user?.displayName)));
              setEditing(true);
              setNotice("");
            }}
          >
            Edit
          </Button>
        )}
        {role === "admin" && editing && !locked ? (
          <Button
            variant="secondary"
            onClick={() => {
              const closer = user?.displayName?.trim() || "Admin";
              const next = { ...row, date, countedBy: closer, accepted: false, draft: true };
              book.setCashClose(next);
              setDraft(next);
              setEditing(countStarted(next) ? false : true);
              setResult({ ok: true, message: "Draft saved. Staff can still enter charges." });
              void pushClose(date, next).catch((error: unknown) => {
                setResult({ ok: false, message: error instanceof Error ? error.message : "Saved on this browser, but not shared." });
              });
            }}
          >
            Save draft
          </Button>
        ) : null}
        {role === "admin" && saved && !saved.draft && !editing ? (
          <Button
            onClick={() => {
              const next = {
                ...saved,
                creditGiven: liveCredit?.given ?? saved.creditGiven,
                creditPaid: liveCredit?.paid ?? saved.creditPaid,
                credits: liveCredit?.unpaid ?? saved.credits,
                accepted: !accepted,
                draft: false,
              };
              book.setCashClose(next);
              setResult({
                ok: true,
                message: next.accepted ? `${formatDay(date)} accepted. Staff cannot change it.` : `${formatDay(date)} opened again.`,
              });
              void pushClose(date, next).catch((error: unknown) => {
                setResult({ ok: false, message: error instanceof Error ? error.message : "Saved on this browser, but not shared." });
              });
            }}
          >
            {accepted ? "Open again" : "Accept"}
          </Button>
        ) : null}
        {locked ? null : confirmClear ? (
          <>
            <Button
              variant="danger"
              onClick={() => {
                book.clearCashClose(date);
                void pushClose(date, null).catch(() => undefined);
                setDraft(blank(date, 0, counterName(book.employees, user?.displayName)));
                setEditing(true);
                setConfirmClear(false);
                setResult({ ok: true, message: `Closing for ${formatDay(date)} successfully cleared.` });
              }}
            >
              Clear {formatDay(date)}
            </Button>
            <Button variant="secondary" onClick={() => setConfirmClear(false)}>
              Keep
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={() => setConfirmClear(true)}>
            Clear
          </Button>
        )}
        <Button variant="secondary" onClick={() => window.print()}>
          Print
        </Button>
      </div>
      {notice ? <p className="no-print mt-3 text-center text-sm text-muted">{notice}</p> : null}
      <ResultDialog result={result} onClose={() => setResult(null)} />
    </div>
  );
}

function CheckCard({
  check,
  fixed,
  locked,
  hold,
  onFixed,
}: {
  check: ReturnType<typeof checkClose>;
  fixed: number;
  locked: boolean;
  hold: boolean;
  onFixed: (amount: number) => void;
}) {
  if (check.last == null) {
    return (
      <section className="mt-4 rounded-xl border border-line bg-surface p-5">
        <h2 className="font-medium">Opening</h2>
      </section>
    );
  }

  const shown = hold ? { ...check, difference: null, unfixed: null } : check;

  return (
    <section className="mx-auto mt-4 max-w-lg rounded-xl border border-line bg-surface p-5 text-center">
      <p className="text-xs font-semibold tracking-widest text-faint">DIFFERENCE</p>
      <p
        className={cn(
          "mt-1 font-display text-4xl tabular-nums",
          shown.difference == null ? "text-ink" : shown.difference < 0 ? "text-bad" : shown.difference > 0 ? "text-warn" : "text-accent",
        )}
      >
        {diffLabel(shown.difference)}
      </p>
      <h2 className="mt-5 font-medium">Put together</h2>
      <dl className="mx-auto mt-3 grid max-w-md gap-3 text-left text-lg">
        <Pair label={`Opening, ${formatDay(check.lastDate)}`} value={inr(check.last)} />
        <Pair label="Counter collection" value={check.collected == null ? "—" : `+${inr(check.collected)}`} />
        {check.personalGpay > 0 ? <Pair label="Personal service, personal account only" value={`−${inr(check.personalGpay)}`} /> : null}
        {check.departmentGpay > 0 ? <Pair label="Personal department, personal account only" value={`−${inr(check.departmentGpay)}`} /> : null}
        {check.bankDepartment > 0 ? <Pair label="Department paid from the centre" value={`−${inr(check.bankDepartment)}`} /> : null}
        {check.creditGiven > 0 ? <Pair label="Credit given, not a shortage" value={`−${inr(check.creditGiven)}`} /> : null}
        <Pair label="Credit repaid, not an excess" value={`+${inr(check.creditPaid)}`} />
        {check.advanceIn > 0 ? <Pair label="Advance received, not an excess" value={`+${inr(check.advanceIn)}`} /> : null}
        {check.advanceServed > 0 ? <Pair label="Advance served, not a shortage" value={`−${inr(check.advanceServed)}`} /> : null}
        {check.advanceRefunded > 0 ? <Pair label="Advance refunded in cash" value={`−${inr(check.advanceRefunded)}`} /> : null}
        {check.cashIn > 0 ? <Pair label="Cash in, own bank, not income" value={`+${inr(check.cashIn)}`} /> : null}
        {check.paidOut > 0 ? <Pair label="Expenses" value={`−${inr(check.paidOut)}`} /> : null}
        {check.profitTaken > 0 ? <Pair label="Transferred out" value={`−${inr(check.profitTaken)}`} /> : null}
      </dl>
      {hold ? null : shown.missing.length > 0 ? (
        <p className="mt-3 text-sm text-muted">
          Counter missing: {check.missing.map((item) => formatDay(item)).join(", ")}.
        </p>
      ) : shown.difference === 0 ? null : (
        <div className="mx-auto mt-4 max-w-xs text-left">
          <label className="block max-w-xs text-sm">
            <span className="mb-1 block text-muted">Fixed</span>
            <MoneyField label="Amount fixed" value={fixed} disabled={locked} onChange={(amount) => onFixed(amount ?? 0)} />
          </label>
          {fixed !== 0 && (check.unfixed ?? 0) !== 0 ? (
            <p className="mt-2 text-sm">
              Still open {(check.unfixed ?? 0) < 0 ? "short" : "excess"}{" "}
              <span className={cn("font-medium tabular-nums", (check.unfixed ?? 0) < 0 ? "text-bad" : "text-warn")}>{inr(Math.abs(check.unfixed ?? 0))}</span>
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}

function diffLabel(difference: number | null): string {
  if (difference == null) return "—";
  if (difference === 0) return "Balanced";
  if (difference < 0) return `Short ${inr(Math.abs(difference))}`;
  return `Excess ${inr(difference)}`;
}

function PaidOut({
  date,
  rows,
  amount,
  note,
  onAmount,
  onNote,
  onSaved,
  onFailed,
  onReload,
  locked,
}: {
  date: string;
  rows: CentrePayout[];
  amount: number | null;
  note: string;
  onAmount: (value: number | null) => void;
  onNote: (value: string) => void;
  onSaved: (message: string) => void;
  onFailed: (message: string) => void;
  onReload: () => void;
  locked: boolean;
}) {
  const [pending, setPending] = useState(false);
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  return (
    <section className="mx-auto mt-3 max-w-lg rounded-xl border border-line bg-surface p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-medium">Paid out</h2>
        <p className="text-sm tabular-nums text-muted">{inr(total)}</p>
      </div>
      {rows.length > 0 ? (
        <ul className="mt-3 divide-y divide-line">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span>
                <span className="font-medium">{row.note || payoutLabel(row.category)}</span>
                <span className="text-muted"> · {row.by}</span>
              </span>
              <span className="flex items-center gap-2">
                <span className="tabular-nums">{inr(row.amount)}</span>
                {locked ? null : (
                <Button
                  className="no-print"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    void removeCentrePayout({ data: row.id })
                      .then(() => {
                        onSaved("Payment successfully deleted.");
                        onReload();
                      })
                      .catch((error: unknown) => onFailed(error instanceof Error ? error.message : "Payment was not deleted."));
                  }}
                >
                  Delete
                </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {locked ? null : (
      <form
        className="no-print mt-3 grid gap-3 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          const written = note.trim();
          if (!written) {
            onFailed("Write what was paid.");
            return;
          }
          setPending(true);
          void addCentrePayout({ data: { date, category: payoutKind(written), amount: amount ?? 0, note: written } })
            .then(() => {
              onAmount(null);
              onNote("");
              onSaved("Payment successfully saved.");
              onReload();
            })
            .catch((error: unknown) => onFailed(error instanceof Error ? error.message : "Payment was not saved."))
            .finally(() => setPending(false));
        }}
      >
        <label className="block text-sm">
          <span className="mb-1 block text-muted">What was paid</span>
          <input
            aria-label="What was paid"
            className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
            value={note}
            placeholder="eg. tea, stationery, donation"
            onChange={(event) => onNote(event.target.value.slice(0, 80))}
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted">Amount</span>
          <MoneyField label="Amount paid" value={amount} onChange={onAmount} />
        </label>
        <div>
          <Button type="submit" disabled={pending}>
            Add payment
          </Button>
        </div>
      </form>
      )}
    </section>
  );
}

function ClosingParts({ cash, wallets, bank }: { cash: number; wallets: number; bank: number }) {
  const parts = [
    cash > 0 ? `Cash ${inr(cash)}` : null,
    wallets > 0 ? `Wallets ${inr(wallets)}` : null,
    bank > 0 ? `Bank ${inr(bank)}` : null,
  ].filter((part): part is string => part != null);
  if (parts.length < 2) return null;
  return <p className="mt-1 text-base tabular-nums">{parts.join(" · ")}</p>;
}

function AccountTile({ label, count, total, tone }: { label: string; count: number; total: number; tone: "bad" | "warn" }) {
  return (
    <div className={cn("rounded-xl border border-line p-5", tone === "bad" ? "bg-bad-soft" : "bg-warn-soft")}>
      <p className="text-xs font-semibold tracking-widest text-faint">{label.toUpperCase()}</p>
      <p className={cn("mt-1 font-display text-3xl tabular-nums", tone === "bad" ? "text-bad" : "text-warn")}>
        {count === 0 ? "None" : inr(total)}
      </p>
      {count > 0 ? <p className="mt-1 text-sm text-muted">{count} {count === 1 ? "day" : "days"}</p> : null}
    </div>
  );
}

function AccountList({
  title,
  lines,
  onOpen,
}: {
  title: string;
  lines: { date: string; unfixed: number }[];
  onOpen: (date: string) => void;
}) {
  return (
    <div>
      <h3 className="text-sm font-medium">{title}</h3>
      {lines.length === 0 ? (
        <p className="mt-2 text-sm text-muted">None open.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {lines.map((line) => (
            <li key={line.date}>
              <button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-sm" onClick={() => onOpen(line.date)}>
                <span>{formatDay(line.date)}</span>
                <span className={cn("tabular-nums", title === "Short" ? "text-bad" : "text-warn")}>{inr(Math.abs(line.unfixed))}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Pair({ label, value, tone = "ink" }: { label: string; value: string; tone?: "ink" | "good" | "bad" | "warn" }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted">{label}</dt>
      <dd className={cn("font-medium tabular-nums", tone === "bad" && "text-bad", tone === "warn" && "text-warn", tone === "good" && "text-accent")}>{value}</dd>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-muted">{label}</span>
      {children}
    </label>
  );
}

function cashEntries(close?: CashClose): { amount: number; note: string }[] {
  if (!close) return [];
  if ((close.cashIns ?? []).length > 0) return close.cashIns ?? [];
  if ((close.cashIn ?? 0) > 0) return [{ amount: close.cashIn ?? 0, note: close.cashInNote ?? "" }];
  return [];
}

function transferEntries(close?: CashClose): { amount: number; note: string }[] {
  if (!close) return [];
  if ((close.transfers ?? []).length > 0) return close.transfers ?? [];
  if ((close.profitTaken ?? 0) > 0) return [{ amount: close.profitTaken ?? 0, note: close.profitNote ?? "" }];
  return [];
}

function transferPatch(lines: { amount: number; note: string }[]) {
  return {
    transfers: lines,
    profitTaken: lines.reduce((sum, line) => sum + line.amount, 0),
    profitNote: lines.map((line) => line.note).filter(Boolean).join(", ").slice(0, 80),
  };
}

function blank(date: string, credits = 0, countedBy = ""): CashClose {
  return {
    date,
    notes: emptyNotes(),
    eDistrict: 0,
    csc: 0,
    credits,
    bank: 0,
    fixed: 0,
    creditPaid: [],
    creditGiven: [],
    countedBy,
    accepted: false,
    creditSeparate: true,
    advanceHeld: 0,
    advanceServed: 0,
    profitTaken: 0,
    profitNote: "",
    transfers: [],
    cashIn: 0,
    cashInNote: "",
    cashIns: [],
  };
}

function counterName(employees: Employee[], displayName: string | null | undefined): string {
  const name = (displayName ?? "").trim();
  const match = employees.find((employee) => employee.active && employee.name.toLowerCase() === name.toLowerCase());
  return match?.name ?? "";
}

type AdvanceLine = { id: string; customer: string; mobile: string; service: string; staff: string; amount: number; date?: string };
