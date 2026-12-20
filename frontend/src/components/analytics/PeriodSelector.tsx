import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { ALL, PRESETS, type PeriodRange } from './period'

export function PeriodSelector({
  value,
  onChange,
  allowAll = false,
  className,
}: {
  value: PeriodRange
  onChange: (next: PeriodRange) => void
  allowAll?: boolean
  className?: string
}) {
  const presets = [
    ...PRESETS.map((p) => ({ key: p.key, label: p.label, range: p.range() })),
    ...(allowAll ? [{ key: 'all', label: 'Всё время', range: ALL }] : []),
  ]

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div className="flex flex-wrap items-center gap-2">
        {presets.map((p) => {
          const active = p.range.from === value.from && p.range.to === value.to
          return (
            <Button
              key={p.key}
              type="button"
              variant={active ? 'default' : 'outline'}
              className="min-h-11"
              aria-pressed={active}
              onClick={() => onChange(p.range)}
            >
              {p.label}
            </Button>
          )
        })}
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <span>С</span>
            <Input
              type="date"
              aria-label="Начало периода"
              className="min-h-11 w-auto"
              value={value.from}
              max={value.to || undefined}
              onChange={(e) => onChange({ ...value, from: e.target.value })}
            />
          </label>
          <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <span>По</span>
            <Input
              type="date"
              aria-label="Конец периода"
              className="min-h-11 w-auto"
              value={value.to}
              min={value.from || undefined}
              onChange={(e) => onChange({ ...value, to: e.target.value })}
            />
          </label>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Период по событиям (UTC).</p>
    </div>
  )
}
