import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts'
import { Link } from 'react-router-dom'
import { cn } from 'cn'

/** Единая палитра стадий для «Обзора» и дашборда кампании. */
// oxlint-disable-next-line react/only-export-components
export const STAGE_COLORS: Record<string, string> = {
  submitted: '#dc2626',
  reported: '#16a34a',
  clicked: '#d97706',
  course: '#0d9488',
  opened: '#2563eb',
  no_reaction: '#64748b',
}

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

const pctFormat = new Intl.NumberFormat('ru-RU', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
})
const countFormat = new Intl.NumberFormat('ru-RU', {
  maximumFractionDigits: 0,
})

export interface DonutItem {
  label: string
  value: number
  color?: string
  /** Ключ стадии — используется для ссылки itemHref. */
  key?: string
}

export function DonutChart({
  data,
  centerLabel = 'всего',
  centerValue,
  totalValue,
  itemHref,
  emptyText = 'Нет данных для диаграммы',
  className,
}: {
  data: DonutItem[]
  centerLabel?: string
  centerValue?: number
  totalValue?: number
  itemHref?: (key: string) => string | undefined
  emptyText?: string
  className?: string
}) {
  const items = data.map((d, i) => ({
    ...d,
    color: d.color ?? PALETTE[i % PALETTE.length],
  }))
  const valuesTotal = items.reduce((sum, d) => sum + Math.max(0, d.value), 0)
  const total = totalValue ?? valuesTotal
  const nonZero = items.filter((d) => d.value > 0)
  const percent = (value: number) =>
    total > 0 ? `${pctFormat.format((Math.max(0, value) / total) * 100)}%` : '0,0%'
  const shownTotal = centerValue ?? total

  if (total <= 0 || valuesTotal <= 0) {
    return (
      <div
        className={cn(
          'flex min-h-[180px] items-center justify-center rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground',
          className,
        )}
      >
        {emptyText}
      </div>
    )
  }

  const ariaLabel = `Круговая диаграмма стадий: ${items
    .map((item) => `${item.label} — ${countFormat.format(item.value)} (${percent(item.value)})`)
    .join(', ')}`

  return (
    <div className={cn('flex flex-col items-center gap-4 sm:flex-row', className)}>
      <div className="relative h-[210px] w-full max-w-[220px] shrink-0" role="img" aria-label={ariaLabel}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={nonZero}
              dataKey="value"
              nameKey="label"
              innerRadius="64%"
              outerRadius="92%"
              paddingAngle={1.8}
              stroke="none"
            >
              {nonZero.map((item) => (
                <Cell key={item.key ?? item.label} fill={item.color} />
              ))}
            </Pie>
            <Tooltip
              formatter={
                ((value: unknown, name: unknown, entry: { payload?: DonutItem }) => {
                  const v = Number(value ?? 0)
                  return [
                    `${countFormat.format(v)} (${percent(v)})`,
                    entry?.payload?.label ?? String(name ?? ''),
                  ]
                }) as never
              }
              contentStyle={{
                background: 'var(--popover)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                fontSize: 12,
                color: 'var(--popover-foreground)',
              }}
              itemStyle={{ color: 'var(--popover-foreground)' }}
              labelStyle={{ color: 'var(--popover-foreground)' }}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span
            className={cn(
              'leading-none font-semibold tabular-nums',
              shownTotal >= 10000 ? 'text-xl' : 'text-2xl',
            )}
          >
            {countFormat.format(shownTotal)}
          </span>
          <span className="mt-1 text-xs text-muted-foreground">{centerLabel}</span>
        </div>
      </div>
      <ul className="flex w-full min-w-0 flex-1 flex-col gap-1.5">
        {items.map((item) => {
          const href = item.key && itemHref ? itemHref(item.key) : undefined
          const dot = (
            <span
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: item.color }}
              aria-hidden="true"
            />
          )
          const label = (
            <span className="min-w-0 truncate" title={item.label}>
              {item.label}
            </span>
          )
          return (
            <li key={item.key ?? item.label} className="flex items-center gap-2 text-sm">
              {href ? (
                <Link
                  to={href}
                  title="Открыть список сотрудников по этому фильтру"
                  className="-mx-1 flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-0.5 hover:bg-muted/60 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
                >
                  {dot}
                  {label}
                </Link>
              ) : (
                <span className="-mx-1 flex min-w-0 flex-1 items-center gap-2 px-1 py-0.5">
                  {dot}
                  {label}
                </span>
              )}
              <span className="w-12 shrink-0 text-right font-medium tabular-nums">
                {countFormat.format(item.value)}
              </span>
              <span className="w-14 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                {percent(item.value)}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
