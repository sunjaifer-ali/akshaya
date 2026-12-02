import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { inr } from "@/lib/format";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { useTodayKey } from "@/lib/use-today";

export const Route = createFileRoute("/bill")({
  component: BillPage,
});

function BillPage() {
  const today = useTodayKey();
  const { user } = useCurrentUserState();
  const [date, setDate] = useState(today || "");
  const [customer, setCustomer] = useState("");
  const [service, setService] = useState("");
  const [department, setDepartment] = useState("");
  const [charge, setCharge] = useState("");
  const [ready, setReady] = useState(false);
  const departmentPay = rupee(department);
  const serviceCharge = rupee(charge);
  const total = departmentPay + serviceCharge;
  const staff = user?.displayName?.trim() || "";

  return (
    <div>
      <section className="no-print mx-auto max-w-lg">
        <h1 className="font-display text-3xl">Bill generation</h1>
        <p className="mt-1 text-sm text-muted">Print only. This is not added to the counter or the closing.</p>
        <form
          className="mt-4 grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!customer.trim() || !service.trim()) return;
            setReady(true);
            window.setTimeout(() => window.print(), 50);
          }}
        >
          <label className="block text-sm">
            <span className="mb-1 block text-muted">Date</span>
            <input type="date" required className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-muted">Customer name</span>
            <input required className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={customer} onChange={(event) => setCustomer(event.target.value.slice(0, 80))} />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-muted">Service type</span>
            <input required className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={service} onChange={(event) => setService(event.target.value.slice(0, 80))} />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block text-muted">Departmental pay</span>
              <input inputMode="numeric" className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-right text-base tabular-nums outline-none focus:border-accent" value={department} onChange={(event) => setDepartment(event.target.value.replace(/[^\d]/g, "").slice(0, 7))} />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-muted">Service charge</span>
              <input inputMode="numeric" className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-right text-base tabular-nums outline-none focus:border-accent" value={charge} onChange={(event) => setCharge(event.target.value.replace(/[^\d]/g, "").slice(0, 7))} />
            </label>
          </div>
          <p className="text-right font-display text-3xl tabular-nums">Total {inr(total)}</p>
          <Button type="submit">Print bill</Button>
        </form>
      </section>

      {ready ? (
        <article className="bill-sheet mx-auto mt-6 bg-white font-sans text-[13px] leading-snug text-[#102a4c]">
          <header className="bill-head">
            <img src="/akshaya-logo.png" alt="" className="bill-logo" />
            <div className="min-w-0 flex-1 text-center">
              <p className="text-[10px] font-semibold tracking-[0.22em] text-[#1a4f9c]">AKSHAYA</p>
              <h2 className="text-[15px] font-semibold leading-tight">Akshaya Common Service Centre</h2>
              <p className="mt-0.5 text-[11px]">City Centre Complex, Thrikkadeeri, Palakkad 679502</p>
              <p className="text-[11px]">akspkd209@gmail.com · 9495663369</p>
            </div>
            <p className="bill-tag">SERVICE BILL</p>
          </header>

          <dl className="bill-meta">
            <div>
              <dt>Customer</dt>
              <dd>{customer.trim()}</dd>
            </div>
            <div>
              <dt>Date</dt>
              <dd>{showDate(date)}</dd>
            </div>
            <div>
              <dt>Service</dt>
              <dd>{service.trim()}</dd>
            </div>
            <div>
              <dt>Prepared by</dt>
              <dd>{staff || "—"}</dd>
            </div>
          </dl>

          <table className="bill-table">
            <thead>
              <tr>
                <th>Particulars</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Departmental pay</td>
                <td>{inr(departmentPay)}</td>
              </tr>
              <tr>
                <td>Service charge</td>
                <td>{inr(serviceCharge)}</td>
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td>{inr(total)}</td>
              </tr>
            </tfoot>
          </table>

          <p className="bill-words">{rupeesInWords(total)}</p>

          <footer className="bill-foot">
            <p>This bill is for the service shown above. It is not a tax invoice.</p>
            <div>
              <span className="bill-sign" />
              <p>Authorised signature</p>
            </div>
          </footer>
        </article>
      ) : null}
    </div>
  );
}

function rupee(value: string): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return 0;
  return Math.round(amount);
}

function showDate(value: string): string {
  const [year, month, day] = value.split("-");
  if (!year || !month || !day) return value;
  return `${day}-${month}-${year}`;
}

function rupeesInWords(amount: number): string {
  if (amount <= 0) return "Rupees zero only";
  return `Rupees ${words(amount)} only`;
}

function words(amount: number): string {
  if (amount < 100) return under100(amount);
  if (amount < 1000) return join(under100(Math.floor(amount / 100)), "hundred", amount % 100);
  if (amount < 100000) return join(words(Math.floor(amount / 1000)), "thousand", amount % 1000);
  return join(words(Math.floor(amount / 100000)), "lakh", amount % 100000);
}

function join(head: string, unit: string, rest: number): string {
  return rest > 0 ? `${head} ${unit} ${words(rest)}` : `${head} ${unit}`;
}

function under100(amount: number): string {
  const ones = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
  const tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
  if (amount < 20) return ones[amount] || "zero";
  const ten = tens[Math.floor(amount / 10)] ?? "";
  const one = ones[amount % 10] ?? "";
  return one ? `${ten} ${one}` : ten;
}
