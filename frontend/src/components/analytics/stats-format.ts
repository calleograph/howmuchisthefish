export const PAGE_SIZE = 25

const numberFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })

export const formatNumber = (n: number) => numberFormat.format(n)
export const formatPercent = (n: number) => `${numberFormat.format(n)}%`
