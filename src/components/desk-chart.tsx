import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { chartColors } from "@/lib/chart-colors";
import { inr } from "@/lib/format";

export function DeskChart({ points }: { points: { label: string; amount: number }[] }) {
  return (
    <ResponsiveContainer width="100%" height={208} minWidth={0}>
      <BarChart data={points} barCategoryGap={8}>
        <XAxis dataKey="label" tick={{ fill: chartColors.faint, fontSize: 12 }} axisLine={false} tickLine={false} />
        <YAxis hide />
        <Tooltip
          cursor={{ fill: chartColors.line }}
          formatter={(value) => [inr(Number(value)), "Collection"]}
          contentStyle={{ border: `1px solid ${chartColors.line}`, borderRadius: 8, background: chartColors.surface }}
        />
        <Bar dataKey="amount" fill={chartColors.accent} radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}
