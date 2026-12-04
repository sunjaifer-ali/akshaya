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
  const [mobile, setMobile] = useState("");
  const [service, setService] = useState("");
  const [department, setDepartment] = useState("");
  const [charge, setCharge] = useState("");
  const [mode, setMode] = useState<"Cash" | "UPI" | "Card">("Cash");
  const [status, setStatus] = useState<"Paid" | "Pending">("Paid");
  const [ready, setReady] = useState(false);
  const [billNo, setBillNo] = useState("");
  const [printedAt, setPrintedAt] = useState("");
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
            setBillNo(nextBillNo());
            setPrintedAt(nowStamp());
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
            <span className="mb-1 block text-muted">Mobile, optional</span>
            <input inputMode="numeric" className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={mobile} onChange={(event) => setMobile(event.target.value.replace(/\D/g, "").slice(0, 10))} />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-muted">Service</span>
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
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block text-muted">Payment mode</span>
              <select className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={mode} onChange={(event) => setMode(event.target.value as "Cash" | "UPI" | "Card")}>
                <option>Cash</option>
                <option>UPI</option>
                <option>Card</option>
              </select>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-muted">Payment status</span>
              <select className="h-11 w-full rounded-sm border border-line bg-bg px-3 text-base outline-none focus:border-accent" value={status} onChange={(event) => setStatus(event.target.value as "Paid" | "Pending")}>
                <option>Paid</option>
                <option>Pending</option>
              </select>
            </label>
          </div>
          <p className="text-right font-display text-3xl tabular-nums">Total {inr(total)}</p>
          <Button type="submit">Print bill</Button>
        </form>
      </section>

      {ready ? (
        <article className="bill-sheet mx-auto mt-6 bg-white font-sans text-[12px] leading-snug text-black">
          <div className="flex items-center gap-3 border-b border-black pb-2">
            <img src="/akshaya-logo.png" alt="" width="42" height="34" className="h-10 w-auto" />
            <div className="min-w-0 flex-1 text-center">
              <p className="text-sm font-semibold leading-tight">AKSHAYA COMMON SERVICE CENTRE</p>
              <p className="mt-0.5 text-[11px] leading-snug">CITY CENTRE COMPLEX, THRIKKADEERI, PALAKKAD – 679502</p>
              <p className="text-[11px]">akspkd209@gmail.com · 9495663369</p>
            </div>
          </div>
          <div className="mt-2 flex items-start justify-between gap-3">
            <p className="font-semibold tracking-wide">SERVICE BILL</p>
            <p className="text-right">
              {billNo}
              <span className="block">{showDate(date)} · {printedAt}</span>
            </p>
          </div>
          <p className="mt-2 break-words">Customer: {customer.trim()}</p>
          {mobile ? <p className="mt-0.5">Mobile: {mobile}</p> : null}
          <p className="mt-0.5 break-words">Service: {service.trim()}</p>
          <table className="mt-2 w-full border-collapse">
            <thead>
              <tr className="border-y border-black">
                <th className="py-1 text-left font-medium">Particulars</th>
                <th className="py-1 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="py-1">Departmental Pay</td>
                <td className="py-1 text-right tabular-nums">{inr(departmentPay)}</td>
              </tr>
              <tr>
                <td className="py-1">Service Charge</td>
                <td className="py-1 text-right tabular-nums">{inr(serviceCharge)}</td>
              </tr>
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-black text-sm font-semibold">
                <td className="py-1.5">Total</td>
                <td className="py-1.5 text-right tabular-nums">{inr(total)}</td>
              </tr>
            </tfoot>
          </table>
          <p className="mt-1 text-[11px]">{rupeesInWords(total)}</p>
          <p className="mt-2">Payment: {mode} · {status}</p>
          <div className="mt-6 flex items-end justify-between text-[11px]">
            <p>{staff ? `Prepared by: ${staff}` : "Prepared by:"}</p>
            <p>Authorised signature</p>
          </div>
          <p className="mt-3 text-center text-[11px]">Thank you.</p>
        </article>
      ) : null}
    </div>
  );
}

function nextBillNo(): string {
  const now = new Date();
  const stamp = now.toISOString().replace(/\D/g, "").slice(0, 14);
  const tail = Math.floor(Math.random() * 900 + 100);
  return `AK-${stamp}-${tail}`;
}

function nowStamp(): string {
  return new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).format(new Date());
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