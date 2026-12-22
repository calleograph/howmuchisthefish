import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'

export interface PeriodRange {
  from: string
  to: string
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10)

function utcToday() {
  const n = new Date()
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()))
}

export function lastDaysRange(days: number): PeriodRange {
  const to = utcToday()
  const from = new Date(to)
  from.setUTCDate(from.getUTCDate() - (days - 1))
  return { from: isoDate(from), to: isoDate(to) }
}

function quarterRange(): PeriodRange {
  const to = utcToday()
  const from = new Date(Date.UTC(to.getUTCFullYear(), Math.floor(to.getUTCMonth() / 3) * 3, 1))
  return { from: isoDate(from), to: isoDate(to) }
}

function yearRange(): PeriodRange {
  const to = utcToday()
  return { from: `${to.getUTCFullYear()}-01-01`, to: isoDate(to) }
}

export const PRESETS: { key: string; label: string; range: () => PeriodRange }[] = [
  { key: '7', label: '7 дней', range: () => lastDaysRange(7) },
  { key: '30', label: '30 дней', range: () => lastDaysRange(30) },
  { key: '90', label: '90 дней', range: () => lastDaysRange(90) },
  { key: 'quarter', label: 'Квартал', range: quarterRange },
  { key: 'year', label: 'Год', range: yearRange },
]

export const ALL: PeriodRange = { from: '', to: '' }

export function buildPeriodQuery(from: string, to: string) {
  const q = new URLSearchParams()
  if (from) q.set('from', from)
  if (to) q.set('to', to)
  if (!from && !to) q.set('all', '1')
  const s = q.toString()
  return s ? `?${s}` : ''
}

/**
 * Синхронизирует from/to с URL. Если defaultDays задан, а в URL периода нет,
 * подставляет последние defaultDays дней (в т.ч. в URL) — нужно, чтобы серверные
 * срезы не молчали в дефолтных «последних 30 днях» при другом выбранном пресете.
 */
export function usePeriodParams({ defaultDays }: { defaultDays?: number } = {}) {
  const [searchParams, setSearchParams] = useSearchParams()
  const hasPeriod = searchParams.has('from') || searchParams.has('to')
  const hasAll = searchParams.get('all') === '1'
  const defaults = defaultDays ? lastDaysRange(defaultDays) : ALL
  const from = hasPeriod ? (searchParams.get('from') ?? '') : hasAll ? '' : defaults.from
  const to = hasPeriod ? (searchParams.get('to') ?? '') : hasAll ? '' : defaults.to

  useEffect(() => {
    if (hasPeriod || hasAll || !defaultDays) return
    const next = new URLSearchParams(searchParams)
    next.set('from', defaults.from)
    next.set('to', defaults.to)
    setSearchParams(next, { replace: true })
  }, [hasPeriod, hasAll, defaultDays, defaults.from, defaults.to, searchParams, setSearchParams])

  const setPeriod = (next: PeriodRange) => {
    setSearchParams(
      (prev) => {
        const q = new URLSearchParams(prev)
        if (next.from) q.set('from', next.from)
        else q.delete('from')
        if (next.to) q.set('to', next.to)
        else q.delete('to')
        if (!next.from && !next.to) q.set('all', '1')
        else q.delete('all')
        return q
      },
      { replace: true },
    )
  }

  return { from, to, setPeriod }
}

