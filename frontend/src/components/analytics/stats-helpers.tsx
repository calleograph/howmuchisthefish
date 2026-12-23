import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TableHead } from '@/components/ui/table'
import { cn } from '@/lib/utils'
import { formatNumber, PAGE_SIZE } from './stats-format'

export function DeltaCell({ value, unit = '' }: { value: number; unit?: string }) {
  const suffix = unit ? ` ${unit}` : ''
  if (!value) {
    return <span className="text-muted-foreground tabular-nums">{`0${suffix}`}</span>
  }
  const positive = value > 0
  return (
    <span className={cn('font-medium tabular-nums', positive ? 'text-destructive' : 'text-success')}>
      {`${positive ? '+' : ''}${formatNumber(value)}${suffix}`}
    </span>
  )
}

export function SortableHead({
  label,
  column,
  sortBy,
  sortDir,
  onSort,
  className,
  title,
}: {
  label: string
  column: string
  sortBy: string
  sortDir: 'asc' | 'desc'
  onSort: (column: string) => void
  className?: string
  title?: string
}) {
  const active = sortBy === column
  const Icon = !active ? ArrowUpDown : sortDir === 'asc' ? ArrowUp : ArrowDown
  return (
    <TableHead className={cn('h-auto p-0', className)}>
      <Button
        variant="ghost"
        className="min-h-11 gap-0.5 px-1.5 font-medium text-muted-foreground hover:text-foreground"
        onClick={() => onSort(column)}
        aria-label={`Сортировать по «${label}»`}
        title={title}
      >
        {label}
        <Icon className={cn('size-3.5', !active && 'opacity-50')} />
      </Button>
    </TableHead>
  )
}

export function TablePagination({
  page,
  total,
  onPage,
}: {
  page: number
  total: number
  onPage: (page: number) => void
}) {
  if (total <= 0) return null
  const start = (page - 1) * PAGE_SIZE + 1
  const end = Math.min(page * PAGE_SIZE, total)
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm text-muted-foreground tabular-nums">
        {`Показано ${start}–${end} из ${total}`}
      </span>
      <div className="flex items-center gap-2">
        <Button variant="outline" className="min-h-11" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Назад
        </Button>
        <Button
          variant="outline"
          className="min-h-11"
          disabled={page * PAGE_SIZE >= total}
          onClick={() => onPage(page + 1)}
        >
          Вперёд
        </Button>
      </div>
    </div>
  )
}
