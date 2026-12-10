import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useRefresh } from "@/lib/use-refresh";
import { MonthBar } from "@/components/month-bar";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/confirm-button";
import { ResultDialog, type Result } from "@/components/result-dialog";
import { shouldSignalCreditPaid, signalCreditPaid } from "@/lib/ledger/credit-link";
import { addAdvance, addCustomerMove, advanceDesk, assignRepayment, creditRegister, customerCreditDesk, giveAdvanceService, refundAdvance, removeAdvance, removeCustomerMove, updateAdvance, writeOffCredit, type OpenAdvance, type OpenCredit, type PaidAdvance, type RefundedAdvance } from "@/lib/centre.functions";
import { downloadWorkbook } from "@/lib/excel";
import { inr } from "@/lib/format";
import { cn } from "@/lib/cn";
import { addDays, formatDay, formatMonth } from "@/lib/ledger/dates";
import { readMonth } from "@/lib/search";
import { useResolvedMonth, useTodayKey } from "@/lib/use-today";

export const Route = createFileRoute("/credit")({
  validateSearch: readMonth,
  component: CreditPage,
});

type Line = { id: string; date: string; staff: string; customer: string; mobile: string; kind: string; amount: number; destination?: string };

function CreditPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const month = useResolvedMonth(search.m ?? "");
  const today = useTodayKey();
  const [role, setRole] = useState<"admin" | "employee">("employee");
  const [payFor, setPayFor] = useState("");
  const [writeFor, setWriteFor] = useState("");
  const [payAmount, setPayAmount] = useState("");
  const [payMobile, setPayMobile] = useState("");
  const [payKey, setPayKey] = useState("");
  const [payWhere, setPayWhere] = useState<"cash" | "gpay" | "personal">("cash");
  const [customer, setCustomer] = useState("");
  const [mobile, setMobile] = useState("");
  const [amount, setAmount] = useState("");
  const [department, setDepartment] = useState("");
  const [credit, setCredit] = useState(0);
  const [debit, setDebit] = useState(0);
  const [open, setOpen] = useState<OpenCredit[]>([]);
  const [unallocated, setUnallocated] = useState<{ id: string; name: string; amount: number; date: string; reason: string; choices: { date: string; customer: string; mobile: string; balance: number }[] }[]>([]);
  const [pickFor, setPickFor] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [tab, setTab] = useState<"credit" | "advance">("credit");
  const [day, setDay] = useState("");

  const load = () => {
    void customerCreditDesk({ data: month })
      .then((result) => {
        setRole(result.role === "admin" ? "admin" : "employee");
        setCredit(result.credit);
        setDebit(result.debit);
        setOpen(result.open);
        setUnallocated(result.unallocated ?? []);
        setLines(result.lines);
      })
      .catch((error: unknown) => setNotice(error instanceof Error ? error.message : "Credit did not open."));
  };

  useRefresh(load, 60000, [month]);

  const givenLines = lines.filter((line) => line.kind === "credit" && (!day || line.date === day));
  const paidLines = lines.filter((line) => line.kind === "debit" && (!day || line.date === day));
  const monthGiven = lines.filter((line) => line.kind === "credit").reduce((sum, line) => sum + line.amount, 0);
  const monthPaid = lines.filter((line) => line.kind === "debit").reduce((sum, line) => sum + line.amount, 0);
  const writtenLines = lines.filter((line) => line.kind === "writeoff" && (!day || line.date === day));
  const monthWritten = lines.filter((line) => line.kind === "writeoff").reduce((sum, line) => sum + line.amount, 0);
  const stillUnpaid = open.reduce((sum, line) => sum + line.balance, 0);
  const movementDates = [...new Set(lines.map((line) => line.date))].sort((a, b) => (a < b ? 1 : -1));

  return (
    <div>
      <PageHeader
        kicker="CREDIT"
        title="Credit and advances"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {role === "admin" && tab === "credit" ? (
              <Button
                variant="secondary"
                disabled={downloading}
                onClick={() => {
                  setDownloading(true);
                  void creditRegister()
                    .then((book) =>
                      downloadWorkbook("Credits.xlsx", [
                        {
                          name: "Credits",
                          rows: [
                            ["Date", "Staff", "Customer", "Mobile", "Type", "Amount", "Received in"],
                            ...book.lines.map((line) => [line.date, line.staff, line.customer, line.mobile, line.kind, line.amount, line.destination || ""]),
                          ],
                        },
                        {
                          name: "Still unpaid",
                          rows: [
                            ["Started", "Staff", "Customer", "Mobile", "Balance"],
                            ...book.open.map((line) => [line.date, line.staff, line.customer, line.mobile, line.balance]),
                          ],
                        },
                      ]),
                    )
                    .then(() => setResult({ ok: true, message: "All credit details downloaded." }))
                    .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "The file was not downloaded." }))
                    .finally(() => setDownloading(false));
                }}
              >
                {downloading ? "Downloading…" : "Download"}
              </Button>
            ) : null}
            <MonthBar
              month={month}
              onChange={(next) => {
                setDay("");
                void navigate({ search: { m: next } });
              }}
            />
          </div>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-2" role="tablist" aria-label="Credit and advances">
        {(
          [
            ["credit", "Credit"],
            ["advance", "Advances"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={cn(
              "min-h-14 rounded-lg px-4 text-lg font-medium",
              tab === id ? "bg-accent text-accent-ink" : "border border-line bg-surface text-ink",
            )}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "advance" ? <AdvanceBlock month={month} /> : null}
      {tab === "credit" ? (
      <>
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <TotalTile label="Still unpaid" value={stillUnpaid} note="Open credit" tone="ink" />
        <TotalTile label="Credit given" value={role === "admin" ? monthGiven : credit} note={role === "admin" ? `${formatMonth(month)} · today ${inr(credit)}` : "Today"} tone="bad" />
        <TotalTile label="Credit received" value={role === "admin" ? monthPaid : debit} note={role === "admin" ? `${formatMonth(month)} · today ${inr(debit)}` : "Today"} tone="good" />
        {role === "admin" ? <TotalTile label="Bad credit" value={monthWritten} note="Written off" tone="bad" /> : null}
      </section>
      {role === "admin" ? (
        <div className="mt-4">
          <DaySelect value={day} dates={movementDates} onChange={setDay} />
        </div>
      ) : null}
      <section className="mt-4 rounded-xl border border-line bg-surface p-5">
        <h2 className="font-display text-2xl">Still unpaid</h2>
        {open.length === 0 ? <p className="mt-2 text-sm text-muted">Nobody owes money.</p> : null}
        {unallocated.length > 0 ? (
          <div className="mt-3 rounded-sm border border-line bg-bg p-3">
            <p className="text-sm font-medium">Unallocated repayment</p>
            <ul className="mt-2 divide-y divide-line">
              {unallocated.map((item) => (
                <li key={`${item.id}-${item.date}-${item.amount}`} className="py-2 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span>
                      {item.name} · {formatDay(item.date)} · {inr(item.amount)} not placed
                      <span className="mt-0.5 block text-xs text-faint">{item.reason}</span>
                    </span>
                    {item.choices.length > 0 ? <Button size="sm" variant="secondary" onClick={() => setPickFor(item.id)}>Choose credit</Button> : null}
                  </div>
                  {pickFor === item.id ? (
                    <ul className="mt-2 space-y-1">
                      {item.choices.map((choice) => (
                        <li key={`${choice.customer}-${choice.mobile}-${choice.date}-${choice.balance}`}>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={pending}
                            onClick={() => {
                              setPending(true);
                              void assignRepayment({ data: { id: item.id, customer: choice.customer, mobile: choice.mobile, creditDate: choice.date } })
                                .then(() => {
                                  setPickFor("");
                                  setResult({ ok: true, message: "Payment placed on the chosen credit. The original amount and date are unchanged." });
                                  load();
                                })
                                .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "That credit was not chosen." }))
                                .finally(() => setPending(false));
                            }}
                          >
                            {choice.customer} · {choice.mobile || "No mobile"} · {formatDay(choice.date)} · {inr(choice.balance)}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {byMonth(open).map((group) => (
          <div key={group.month}>
            <h3 className="mt-4 text-xs font-semibold tracking-widest text-faint">{formatMonth(group.month)}</h3>
            <ul className="divide-y divide-line">
              {group.rows.map((line) => (
            <li key={line.id} className="py-3 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span>
                  {line.customer}
                  <span className="mt-0.5 block text-xs text-faint">
                    {line.id.slice(0, 8)} · {formatDay(line.date)} · opened {inr(line.opened)} · left {inr(line.balance)}
                    {line.staff ? ` · ${line.staff}` : ""}
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  <span className="text-lg font-medium tabular-nums">{inr(line.balance)}</span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setPayFor(line.id);
                      setPayKey(crypto.randomUUID());
                      setWriteFor("");
                      setPayAmount(String(line.balance));
                      setPayMobile(line.mobile);
                      setNotice("");
                    }}
                  >
                    Update
                  </Button>
                  {role === "admin" && today && line.date <= addDays(today, -30) ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setWriteFor(line.customer);
                        setPayFor("");
                      }}
                    >
                      Write off
                    </Button>
                  ) : null}
                </span>
              </div>
              {payFor === line.id ? (
                <form
                  className="mt-2 grid gap-2 sm:grid-cols-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    setPending(true);
                    setNotice("");
                    void addCustomerMove({
                      data: { kind: "debit", customer: line.customer, mobile: payMobile || line.mobile, amount: Number(payAmount), creditDate: line.date, creditId: line.id, requestKey: payKey, destination: payWhere },
                    })
                      .then((saved) => {
                        if (saved && "needChoice" in saved && saved.needChoice) {
                          setResult({ ok: false, message: "More than one credit matches. Pick the credit from the list." });
                          return;
                        }
                        setPayFor("");
                        setResult({ ok: true, message: "Payment successfully updated. The unpaid balance has changed." });
                        if (shouldSignalCreditPaid(true)) signalCreditPaid();
                        load();
                      })
                      .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "Payment not updated." }))
                      .finally(() => setPending(false));
                  }}
                >
                  <input
                    inputMode="numeric"
                    aria-label={`Amount paid by ${line.customer}`}
                    className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
                    value={payAmount}
                    onChange={(event) => setPayAmount(event.target.value)}
                  />
                  <input
                    inputMode="numeric"
                    aria-label={`Mobile for ${line.customer}`}
                    placeholder="Mobile"
                    className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
                    value={payMobile}
                    onChange={(event) => setPayMobile(event.target.value)}
                  />
                  <select
                    aria-label={`Received in for ${line.customer}`}
                    className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
                    value={payWhere}
                    onChange={(event) => setPayWhere(event.target.value as "cash" | "gpay" | "personal")}
                  >
                    <option value="cash">Cash (Centre)</option>
                    <option value="gpay">GPay (Centre)</option>
                    <option value="personal">Personal GPay (ACE)</option>
                  </select>
                  <Button type="submit" disabled={pending}>
                    Paid
                  </Button>
                </form>
              ) : null}
              {writeFor === line.customer ? (
                <form
                  className="mt-2 flex flex-wrap items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    setPending(true);
                    void writeOffCredit({ data: { customer: line.customer, amount: line.balance } })
                      .then(() => {
                        setWriteFor("");
                        setResult({ ok: true, message: "Written off as bad credit. It is no longer unpaid, and it is not counted as cash received." });
                        load();
                      })
                      .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "The credit was not written off." }))
                      .finally(() => setPending(false));
                  }}
                >
                  <p className="text-sm text-muted">Write off {inr(line.balance)} as bad credit. No cash comes in.</p>
                  <Button type="submit" disabled={pending}>
                    Confirm write off
                  </Button>
                </form>
              ) : null}
            </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      <div className="mt-4 grid items-start gap-4 sm:grid-cols-2">
      <section className="rounded-xl border border-line border-l-4 border-l-bad bg-surface p-5">
        <h2 className="font-display text-2xl">Credit given</h2>
      <form
        className="mt-4 grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setPending(true);
          setNotice("");
          void addCustomerMove({
            data: {
              kind: "credit",
              customer,
              mobile,
              amount: Number(amount || 0) + Number(department || 0),
              serviceCharge: Number(amount || 0),
              department: Number(department || 0),
            },
          })
            .then(() => {
              setCustomer("");
              setMobile("");
              setAmount("");
              setDepartment("");
              setNotice("");
              setResult({ ok: true, message: "Credit successfully saved." });
              load();
            })
            .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "Credit not saved." }))
            .finally(() => setPending(false));
        }}
      >
        <label className="block text-sm">
          <span className="mb-1 block text-muted">Customer name</span>
          <input
            className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
            value={customer}
            onChange={(event) => setCustomer(event.target.value)}
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted">Mobile, if any</span>
          <input
            inputMode="numeric"
            className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
            value={mobile}
            onChange={(event) => setMobile(event.target.value)}
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted">Service charge</span>
          <input
            inputMode="numeric"
            className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
            value={amount}
            onChange={(event) => setAmount(event.target.value.replace(/[^\d]/g, "").slice(0, 7))}
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted">Department payment</span>
          <input
            inputMode="numeric"
            className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent"
            value={department}
            onChange={(event) => setDepartment(event.target.value.replace(/[^\d]/g, "").slice(0, 7))}
          />
        </label>
        <p className="text-sm text-muted">Credit {inr(Number(amount || 0) + Number(department || 0))}. The service charge is counted in today's collection. Do not enter it again on the counter.</p>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Add credit"}
        </Button>
      </form>
      {notice ? <p className="mt-3 text-sm text-muted">{notice}</p> : null}
      {role === "admin" ? <MoveList lines={givenLines} empty="No credit given in this view." onDelete={(id) => deleteMove(id, setResult, load)} /> : null}
      </section>
      <section className="rounded-xl border border-line border-l-4 border-l-accent bg-surface p-5">
        <h2 className="font-display text-2xl">Credit received</h2>
      {role === "admin" ? <MoveList lines={paidLines} empty="No credit received in this view." onDelete={(id) => deleteMove(id, setResult, load)} /> : <p className="mt-3 text-sm text-muted">Today {inr(debit)}</p>}
      {role === "admin" && writtenLines.length > 0 ? (
        <div className="mt-4">
          <h3 className="text-sm font-medium">Written off</h3>
          <MoveList lines={writtenLines} empty="" onDelete={(id) => deleteMove(id, setResult, load)} />
        </div>
      ) : null}
      </section>
      </div>
      </>
      ) : null}
      <ResultDialog result={result} onClose={() => setResult(null)} />
    </div>
  );
}

function AdvanceBlock({ month }: { month: string }) {
  const today = useTodayKey();
  const [role, setRole] = useState<"admin" | "employee">("employee");
  const [customer, setCustomer] = useState("");
  const [mobile, setMobile] = useState("");
  const [service, setService] = useState("");
  const [amount, setAmount] = useState("");
  const [held, setHeld] = useState(0);
  const [received, setReceived] = useState(0);
  const [open, setOpen] = useState<OpenAdvance[]>([]);
  const [paid, setPaid] = useState<PaidAdvance[]>([]);
  const [refunded, setRefunded] = useState<RefundedAdvance[]>([]);
  const [part, setPart] = useState<Record<string, { service: string; department: string }>>({});
  const [refund, setRefund] = useState<Record<string, { amount: string; note: string }>>({});
  const [edit, setEdit] = useState<{ id: string; customer: string; mobile: string; service: string; amount: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [servedDay, setServedDay] = useState("");

  const load = () => {
    void advanceDesk({ data: month })
      .then((next) => {
        setRole(next.role === "admin" ? "admin" : "employee");
        setHeld(next.held);
        setReceived(next.received);
        setOpen(next.open);
        setPaid(next.paid ?? []);
        setRefunded(next.refunded ?? []);
      })
      .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "Advance did not open." }));
  };

  useRefresh(load, 60000, [month]);

  const servedMonth = paid.filter((line) => line.used.startsWith(month));
  const servedTotal = servedMonth.reduce((sum, line) => sum + line.amount, 0);
  const refundedMonth = refunded.filter((line) => line.refunded.startsWith(month));
  const refundedTotal = refundedMonth.reduce((sum, line) => sum + line.amount, 0);
  const receivedMonth =
    open.filter((line) => line.date.startsWith(month)).reduce((sum, line) => sum + line.amount, 0) +
    paid.filter((line) => line.date.startsWith(month)).reduce((sum, line) => sum + line.amount, 0);
  const servedDates = [...new Set(servedMonth.map((line) => line.used))].sort((a, b) => (a < b ? 1 : -1));
  const shownDay = servedDay.startsWith(month) ? servedDay : "";
  const servedRows = servedMonth.filter((line) => !shownDay || line.used === shownDay);

  return (
    <>
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <TotalTile label="Advance received" value={receivedMonth} note={`${formatMonth(month)} · today ${inr(received)}`} tone="bad" />
        <TotalTile label="Service given" value={servedTotal} note={formatMonth(month)} tone="good" />
        <TotalTile label="Refunded" value={refundedTotal} note={formatMonth(month)} tone="bad" />
        <TotalTile label="Still to serve" value={held} note="Waiting" tone="ink" />
      </section>
      {role === "admin" ? (
        <div className="mt-4">
          <DaySelect value={shownDay} dates={servedDates} onChange={setServedDay} />
        </div>
      ) : null}
      <div className="mt-4 grid items-start gap-4 sm:grid-cols-2">
    <section className="rounded-xl border border-line border-l-4 border-l-bad bg-surface p-5">
      <h2 className="font-display text-2xl">Advance received</h2>
      <form
        className="mt-4 grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setPending(true);
          void addAdvance({ data: { customer, mobile, service, amount: Number(amount) } })
            .then(() => {
              setCustomer("");
              setMobile("");
              setService("");
              setAmount("");
              setResult({ ok: true, message: "Advance successfully saved." });
              load();
            })
            .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "Advance not saved." }))
            .finally(() => setPending(false));
        }}
      >
        <label className="block text-sm">
          <span className="mb-1 block text-muted">Customer name</span>
          <input className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={customer} onChange={(event) => setCustomer(event.target.value)} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted">Mobile, if any</span>
          <input inputMode="numeric" className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={mobile} onChange={(event) => setMobile(event.target.value)} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted">Service</span>
          <input className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={service} onChange={(event) => setService(event.target.value)} />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted">Amount received</span>
          <input inputMode="numeric" className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={amount} onChange={(event) => setAmount(event.target.value)} />
        </label>
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save advance"}</Button>
      </form>
      <h3 className="mt-6 font-medium">Still to serve</h3>
      {open.length === 0 ? <p className="mt-4 text-sm text-muted">No advance is waiting.</p> : null}
      {byMonth(open).map((group) => (
        <div key={group.month}>
          <h3 className="mt-4 text-xs font-semibold tracking-widest text-faint">{formatMonth(group.month)}</h3>
          <ul className="divide-y divide-line">
            {group.rows.map((line) => (
          <li key={line.id} className="py-3 text-sm">
            <div className="flex items-start justify-between gap-3">
              <span>
                <span className="font-medium">{line.customer}</span>
                <span className="mt-0.5 block text-xs text-faint">
                  {line.service} · {line.staff} · {formatDay(line.date)}
                  {line.mobile ? ` · ${line.mobile}` : ""}
                </span>
              </span>
              <span className="text-lg font-medium tabular-nums">{inr(line.amount)}</span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                aria-label={`Service charge for ${line.customer}`}
                inputMode="numeric"
                placeholder="Service charge"
                className="h-9 w-36 rounded-sm border border-line bg-bg px-3 text-base text-ink outline-none focus:border-accent"
                value={part[line.id]?.service ?? ""}
                onChange={(event) => setPart((current) => ({ ...current, [line.id]: { service: event.target.value.replace(/[^\d]/g, "").slice(0, 7), department: current[line.id]?.department ?? "" } }))}
              />
              <input
                aria-label={`Department payment for ${line.customer}`}
                inputMode="numeric"
                placeholder="Department payment"
                className="h-9 w-40 rounded-sm border border-line bg-bg px-3 text-base text-ink outline-none focus:border-accent"
                value={part[line.id]?.department ?? ""}
                onChange={(event) => setPart((current) => ({ ...current, [line.id]: { service: current[line.id]?.service ?? "", department: event.target.value.replace(/[^\d]/g, "").slice(0, 7) } }))}
              />
              <Button
                size="sm"
                disabled={pending}
                onClick={() => {
                  const serviceCharge = Number(part[line.id]?.service || 0);
                  const department = Number(part[line.id]?.department || 0);
                  const served = serviceCharge + department;
                  if (!served || served > line.amount) {
                    setResult({ ok: false, message: served > line.amount ? "That is more than the advance." : "Enter the service charge and the department payment." });
                    return;
                  }
                  setPending(true);
                  void giveAdvanceService({ data: { id: line.id, serviceCharge, department } })
                    .then((saved) => {
                      const rest = saved.left > 0 ? ` ${inr(saved.left)} still in advance.` : "";
                      const wallet = department > 0 ? ` Reduce the wallet by ${inr(department)}.` : "";
                      setResult({ ok: true, message: `Service given.${rest}${wallet} The service charge is in today's collection.` });
                      setPart((current) => ({ ...current, [line.id]: { service: "", department: "" } }));
                      load();
                    })
                    .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "Service not entered." }))
                    .finally(() => setPending(false));
                }}
              >
                Service given
              </Button>
              <input
                aria-label={`Refund amount for ${line.customer}`}
                inputMode="numeric"
                placeholder="Refund"
                className="h-9 w-28 rounded-sm border border-line bg-bg px-3 text-base text-ink outline-none focus:border-accent"
                value={refund[line.id]?.amount ?? ""}
                onChange={(event) => setRefund((current) => ({ ...current, [line.id]: { amount: event.target.value.replace(/[^\d]/g, "").slice(0, 7), note: current[line.id]?.note ?? "" } }))}
              />
              <input
                aria-label={`Refund note for ${line.customer}`}
                placeholder="Note"
                className="h-9 w-32 rounded-sm border border-line bg-bg px-3 text-base text-ink outline-none focus:border-accent"
                value={refund[line.id]?.note ?? ""}
                onChange={(event) => setRefund((current) => ({ ...current, [line.id]: { amount: current[line.id]?.amount ?? "", note: event.target.value.slice(0, 120) } }))}
              />
              <Button
                size="sm"
                disabled={pending}
                onClick={() => {
                  const amount = Number(refund[line.id]?.amount || 0);
                  if (!amount || amount > line.amount) {
                    setResult({ ok: false, message: amount > line.amount ? "That is more than the remaining advance." : "Enter the refund amount." });
                    return;
                  }
                  setPending(true);
                  void refundAdvance({ data: { id: line.id, amount, note: refund[line.id]?.note ?? "", requestKey: crypto.randomUUID() } })
                    .then((saved) => {
                      const rest = saved.left > 0 ? ` ${inr(saved.left)} still in advance.` : "";
                      setResult({ ok: true, message: `Advance refunded in cash.${rest} Reduce the cash by ${inr(amount)}.` });
                      setRefund((current) => ({ ...current, [line.id]: { amount: "", note: "" } }));
                      load();
                    })
                    .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "Refund not saved." }))
                    .finally(() => setPending(false));
                }}
              >
                Refund cash
              </Button>
              {role === "admin" ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={pending}
                  onClick={() => setEdit({ id: line.id, customer: line.customer, mobile: line.mobile, service: line.service, amount: String(line.amount) })}
                >
                  Edit
                </Button>
              ) : null}
              {role === "admin" || (line.mine && line.date === today) ? (
                <ConfirmButton
                  title={`Delete ${line.customer}'s advance?`}
                  detail={`${formatDay(line.date)} · ${inr(line.amount)}. This removes the advance row.`}
                  disabled={pending}
                  onConfirm={() => {
                    setPending(true);
                    void removeAdvance({ data: line.id })
                      .then(() => {
                        setResult({ ok: true, message: "Advance successfully deleted." });
                        load();
                      })
                      .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "Advance not deleted." }))
                      .finally(() => setPending(false));
                  }}
                />
              ) : null}
            </div>
            {edit?.id === line.id ? <AdvanceEdit edit={edit} pending={pending} onChange={setEdit} onCancel={() => setEdit(null)} onSave={() => saveAdvanceEdit(edit, setPending, setResult, setEdit, load)} /> : null}
            </li>
            ))}
          </ul>
        </div>
      ))}
      </section>
      <section className="rounded-xl border border-line border-l-4 border-l-accent bg-surface p-5">
        <h2 className="font-display text-2xl">Service given</h2>
      {role === "admin" ? (
        <>
          {servedRows.length === 0 ? <p className="mt-2 text-sm text-muted">No advance was served in this view.</p> : null}
          {byDay(servedRows.map((line) => ({ ...line, received: line.date, date: line.used }))).map((group) => (
            <div key={group.date}>
              <h3 className="mt-4 text-xs font-semibold tracking-widest text-faint">{formatDay(group.date)}</h3>
              <ul className="divide-y divide-line">
                {group.rows.map((line) => (
              <li key={line.id} className="py-3 text-sm">
                <div className="grid grid-cols-[minmax(0,1fr)_6.5rem_auto] items-center gap-3">
                  <span>
                    <span className="font-medium">{line.customer}</span>
                    <span className="mt-0.5 block text-xs text-faint">
                      {line.service} · {line.staff} · received {formatDay(line.received)}
                      {line.mobile ? ` · ${line.mobile}` : ""}
                    </span>
                  </span>
                  <span className="text-right text-lg font-medium tabular-nums">{inr(line.amount)}</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={pending}
                      onClick={() => setEdit({ id: line.id, customer: line.customer, mobile: line.mobile, service: line.service, amount: String(line.amount) })}
                    >
                      Edit
                    </Button>
                </div>
                {edit?.id === line.id ? <AdvanceEdit edit={edit} pending={pending} onChange={setEdit} onCancel={() => setEdit(null)} onSave={() => saveAdvanceEdit(edit, setPending, setResult, setEdit, load)} /> : null}
              </li>
                ))}
              </ul>
            </div>
          ))}
        </>
      ) : (
        <p className="mt-2 text-sm text-muted">Mark the amount done on the left. The balance stays in advance.</p>
      )}
      </section>
      <section className="mt-4 rounded-xl border border-line border-l-4 border-l-bad bg-surface p-5 sm:col-span-2">
        <h2 className="font-display text-2xl">Refunded</h2>
        {refundedMonth.length === 0 ? <p className="mt-2 text-sm text-muted">No advance was refunded in this view.</p> : null}
        {byDay(refundedMonth.map((line) => ({ ...line, received: line.date, date: line.refunded }))).map((group) => (
          <div key={group.date}>
            <h3 className="mt-4 text-xs font-semibold tracking-widest text-faint">{formatDay(group.date)}</h3>
            <ul className="divide-y divide-line">
              {group.rows.map((line) => (
                <li key={line.id} className="py-3 text-sm">
                  <div className="flex items-start justify-between gap-3">
                    <span>
                      <span className="font-medium">{line.customer}</span>
                      <span className="mt-0.5 block text-xs text-faint">
                        {line.service} · {line.staff} · received {formatDay(line.received)}
                        {line.mobile ? ` · ${line.mobile}` : ""}
                        {line.note ? ` · ${line.note}` : ""}
                      </span>
                    </span>
                    <span className="text-right text-lg font-medium tabular-nums">{inr(line.amount)}</span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      </div>
      <ResultDialog result={result} onClose={() => setResult(null)} />
    </>
  );
}

type AdvanceDraft = { id: string; customer: string; mobile: string; service: string; amount: string };

function saveAdvanceEdit(
  edit: AdvanceDraft,
  setPending: (value: boolean) => void,
  setResult: (value: Result | null) => void,
  setEdit: (value: AdvanceDraft | null) => void,
  load: () => void,
) {
  const amount = Number(edit.amount);
  if (!edit.customer.trim() || !edit.service.trim() || !amount) {
    setResult({ ok: false, message: "Enter the customer, the service, and the amount." });
    return;
  }
  setPending(true);
  void updateAdvance({ data: { id: edit.id, customer: edit.customer, mobile: edit.mobile, service: edit.service, amount } })
    .then(() => {
      setEdit(null);
      setResult({ ok: true, message: "Advance successfully updated." });
      load();
    })
    .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "Advance not updated." }))
    .finally(() => setPending(false));
}

function AdvanceEdit({
  edit,
  pending,
  onChange,
  onCancel,
  onSave,
}: {
  edit: AdvanceDraft;
  pending: boolean;
  onChange: (value: AdvanceDraft) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <form
      className="mt-2 grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <input aria-label="Customer name" className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={edit.customer} onChange={(event) => onChange({ ...edit, customer: event.target.value })} />
      <input aria-label="Mobile" inputMode="numeric" placeholder="Mobile, if any" className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={edit.mobile} onChange={(event) => onChange({ ...edit, mobile: event.target.value })} />
      <input aria-label="Service" className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={edit.service} onChange={(event) => onChange({ ...edit, service: event.target.value })} />
      <input aria-label="Amount" inputMode="numeric" className="h-11 rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={edit.amount} onChange={(event) => onChange({ ...edit, amount: event.target.value.replace(/[^\d]/g, "") })} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function deleteMove(id: string, setResult: (value: Result | null) => void, load: () => void) {
  void removeCustomerMove({ data: id })
    .then(() => {
      setResult({ ok: true, message: "Entry successfully deleted." });
      load();
    })
    .catch((error: unknown) => setResult({ ok: false, message: error instanceof Error ? error.message : "Not deleted." }));
}

function TotalTile({ label, value, note, tone }: { label: string; value: number; note: string; tone: "bad" | "good" | "ink" }) {
  return (
    <div className={cn("rounded-xl border border-line p-4", tone === "bad" ? "bg-bad-soft" : tone === "good" ? "bg-accent-soft" : "bg-surface")}>
      <p className="text-xs font-semibold tracking-widest text-faint">{label.toUpperCase()}</p>
      <p className="mt-1 font-display text-3xl tabular-nums">{inr(value)}</p>
      <p className="mt-1 text-sm text-muted">{note}</p>
    </div>
  );
}

function DaySelect({ value, dates, onChange }: { value: string; dates: string[]; onChange: (day: string) => void }) {
  if (dates.length === 0) return null;
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted">Date</span>
      <select
        aria-label="Date"
        className="h-11 rounded-sm border border-line bg-surface px-3 text-base outline-none focus:border-accent"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">All dates</option>
        {dates.map((date) => (
          <option key={date} value={date}>
            {formatDay(date)}
          </option>
        ))}
      </select>
    </label>
  );
}

function MoveList({ lines, empty, onDelete }: { lines: Line[]; empty: string; onDelete: (id: string) => void }) {
  if (lines.length === 0) return <p className="mt-4 text-sm text-muted">{empty}</p>;
  return (
    <>
      {byDay(lines).map((group) => (
        <div key={group.date}>
          <h3 className="mt-4 text-xs font-semibold tracking-widest text-faint">{formatDay(group.date)}</h3>
          <ul className="divide-y divide-line">
            {group.rows.map((line) => (
              <li key={line.id} className="grid grid-cols-[minmax(0,1fr)_6.5rem_auto] items-center gap-3 py-3 text-sm">
                <span>
                  <span className="font-medium">{line.customer}</span>
                  <span className="mt-0.5 block text-xs text-faint">
                    {line.staff}
                    {line.mobile ? ` · ${line.mobile}` : ""}
                    {line.destination ? ` · ${line.destination}` : ""}
                  </span>
                </span>
                <span className="text-right text-lg font-medium tabular-nums">{inr(line.amount)}</span>
                <ConfirmButton
                  title={`Delete ${line.customer}?`}
                  detail={`${formatDay(line.date)} · ${inr(line.amount)}${line.mobile ? ` · ${line.mobile}` : ""}. The closing figures will be stamped again.`}
                  onConfirm={() => onDelete(line.id)}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

function byMonth<T extends { date: string }>(rows: T[]) {
  const months = [...new Set(rows.map((row) => row.date.slice(0, 7)))].sort((a, b) => (a < b ? 1 : -1));
  return months.map((month) => ({
    month,
    rows: rows.filter((row) => row.date.startsWith(month)).sort((a, b) => (a.date < b.date ? 1 : -1)),
  }));
}

function byDay<T extends { date: string }>(rows: T[]) {
  const order: string[] = [];
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const list = groups.get(row.date);
    if (list) list.push(row);
    else {
      groups.set(row.date, [row]);
      order.push(row.date);
    }
  }
  return order.map((date) => ({ date, rows: groups.get(date) ?? [] }));
}
