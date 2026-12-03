import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { backupHealth } from "@/lib/centre.functions";
import { inr, pct, signedInr } from "@/lib/format";
import { centreSnapshot, dayOn } from "@/lib/ledger/calc";
import { checkClose } from "@/lib/ledger/cash";
import { formatDay, formatFull, isSunday } from "@/lib/ledger/dates";
import { useLedger } from "@/lib/ledger/store";
import { useMounted } from "@/lib/use-mounted";
import { useTodayKey } from "@/lib/use-today";

export const Route = createFileRoute("/manage")({
  component: ManagePage,
});

type Health = Awaited<ReturnType<typeof backupHealth>>;

function ManagePage() {
  const today = useTodayKey();
  const month = today ? today.slice(0, 7) : "";
  const book = useLedger();
  const mounted = useMounted();
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState("");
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
  const day = today ? dayOn(book.days, today) : null;
  const collected = day && /entered on the counter/i.test(day.note) ? day.amount : null;
  const close = today ? book.cashCloses.find((row) => row.date === today) : undefined;
  const check = close ? checkClose(close, book.cashCloses, book.days, book.holidays, book.payouts ?? []) : null;
  const ageHours = health?.present ? hoursSince(health.createdAt) : null;
  const stale = ageHours == null ? Boolean(health?.present) : ageHours > 24;
  const missingPart = health?.present ? PARTS.filter((part) => !health.parts[part.key]) : [];

  useEffect(() => {
    void backupHealth()
      .then((row) => {
        setHealth(row);
        setHealthError("");
      })
      .catch((error: unknown) => setHealthError(error instanceof Error ? error.message : "Backup status did not load."));
  }, []);

  return (
    <div>
      <PageHeader kicker="OWNER" title="Management" lede={today ? formatFull(today) : "Centre book"} />
      <p className="mt-2 text-sm text-muted">A short view. Open Centre or Reports for the full tables.</p>

      <section className="mt-4">
        <h2 className="font-display text-2xl">Today</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Tile label="Collection" value={mounted ? (collected == null ? (today && isSunday(today) ? "Sunday" : "Not in") : inr(collected)) : "—"} note="From the counter" />
          <Tile label="Closing" value={mounted ? closeStatus(check, Boolean(close)) : "—"} note={mounted && check?.difference != null ? `Difference ${signedInr(check.difference)}` : "No difference yet"} />
        </div>
        <Link to="/closing" className="mt-3 inline-block text-sm text-accent">Open closing</Link>
      </section>

      <section className="mt-6">
        <h2 className="font-display text-2xl">This month</h2>
        <p className="mt-1 text-sm text-muted">Month so far</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Tile label="Net collection" value={inr(snap.collection)} note="Month so far" />
          <Tile label="Operating expenses" value={inr(snap.expense)} note="Self expenses are not included" />
          <Tile label="Staff salary" value={inr(snap.salary)} note="Basic and incentive" />
          <Tile label="Margin" value={inr(snap.margin)} note="Collection − expenses − salary" />
        </div>
        <p className="mt-3 text-sm text-muted">
          {snap.lastYearCompared == null ? "No comparable last-year figure." : `Growth against last year: ${snap.growthPct == null ? "—" : pct(snap.growthPct)}.`}
        </p>
        <Link to="/centre" className="mt-2 inline-block text-sm text-accent">Open centre</Link>
      </section>

      <section className="mt-6 rounded-xl border border-line bg-surface p-4">
        <h2 className="font-display text-2xl">Backup</h2>
        {healthError ? <p className="mt-2 text-sm text-bad">{healthError}</p> : null}
        {!health && !healthError ? <p className="mt-2 text-sm text-muted">Loading backup status…</p> : null}
        {health && !health.present ? <p className="mt-2 text-sm text-bad">No backup copy is saved.</p> : null}
        {health?.present ? (
          <div className="mt-3 grid gap-2 text-sm">
            <p>Latest copy: {formatDay(health.takenOn)}{health.createdAt ? `, saved ${health.createdAt.slice(0, 16).replace("T", " ")}` : ""}</p>
            <p>Age: {ageHours == null ? "Time not recorded" : `${Math.round(ageHours)} hour${Math.round(ageHours) === 1 ? "" : "s"}`}</p>
            <p>Version: {health.version ?? "Not marked"}</p>
            <ul>
              {PARTS.map((part) => <li key={part.key}>{part.label}: {health.parts[part.key] ? "Present" : "Missing"}</li>)}
            </ul>
            {stale || missingPart.length > 0 ? <p className="text-bad">{stale ? "The latest copy is more than 24 hours old. " : ""}{missingPart.length > 0 ? `Missing: ${missingPart.map((part) => part.label).join(", ")}.` : ""}</p> : null}
            <p className="text-muted">A copy is saved. This does not confirm it can be restored.</p>
          </div>
        ) : null}
      </section>
    </div>
  );
}

const PARTS = [
  { key: "book", label: "Centre book" },
  { key: "services", label: "Services" },
  { key: "credits", label: "Credits" },
  { key: "advances", label: "Advances" },
  { key: "diary", label: "Diary" },
] as const;

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <p className="text-xs font-semibold tracking-widest text-faint">{label.toUpperCase()}</p>
      <p className="mt-2 font-display text-3xl tabular-nums">{value}</p>
      <p className="mt-1 text-sm text-muted">{note}</p>
    </div>
  );
}

function closeStatus(check: ReturnType<typeof checkClose> | null, started: boolean) {
  if (!started) return "Not closed";
  if (!check || check.difference == null) return "Waiting";
  if (check.difference === 0) return "Balanced";
  return check.difference < 0 ? "Short" : "Excess";
}

function hoursSince(stamp: string) {
  const at = Date.parse(stamp);
  if (!Number.isFinite(at)) return null;
  return (Date.now() - at) / 3600000;
}

