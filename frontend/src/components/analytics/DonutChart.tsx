import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts'
import { cn } from 'cn'

const PALETTE = [
  'var(--chart-1)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-2)',
  'var(--chart-5)',
  '#64748b',
  '#0891b2',
  '#65a30d',
]

export interface DonutItem {
  label: string
  value: number
  color?: string
}

export function DonutChart({
  data,
  centerLabel = 'всего',
  centerValue,
  className,
}: {
  data: DonutItem[]
  centerLabel?: string
  centerValue?: number
  className?: string
}) {
  const items = data.map((d, i) => ({
    ...d,
    color: d.color ?? PALETTE[i % PALETTE.length],
  }))
  const total = items.reduce((sum, d) => sum + Math.max(0, d.value), 0)
  const nonZero = items.filter((d) => d.value > 0)

  if (total <= 0) {
    return (
      <div
        className={cn(
          'flex h-[220px] items-center justify-center rounded-lg border border-dashed text-center text-sm text-muted-foreground',
          className,
        )}
      >
        Нет данных для диаграммы
      </div>
    )
  }

  return (
    <div className={cn('flex flex-col items-center gap-4 sm:flex-row', className)}>
      <div className="relative h-[210px] w-full max-w-[240px] shrink-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={nonZero}
              dataKey="value"
              nameKey="label"
              innerRadius="62%"
              outerRadius="92%"
              paddingAngle={2}
              stroke="none"
            >
              {nonZero.map((item) => (
                <Cell key={item.label} fill={item.color} />
              ))}
            </Pie>
            <Tooltip
              formatter={((value: unknown, name: unknown) => [
                `${String(value ?? 0)} (${Math.round((Number(value ?? 0) / total) * 100)}%)`,
                String(name ?? ''),
              ]) as never}
              contentStyle={{
                background: 'var(--popover)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                fontSize: 12,
                color: 'var(--popover-foreground)',
              }}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-2xl leading-none font-semibold tabular-nums">
            {centerValue ?? total}
          </span>
          <span className="mt-1 text-xs text-muted-foreground">{centerLabel}</span>
        </div>
      </div>
      <ul className="flex w-full min-w-0 flex-1 flex-col gap-2">
        {items.map((item) => (
          <li key={item.label} className="flex items-center gap-2 text-sm">
            <span
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: item.color }}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate" title={item.label}>
              {item.label}
            </span>
            <span className="font-medium tabular-nums">{item.value}</span>
            <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">
              {Math.round((item.value / total) * 100)}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
