import type { ReactNode } from 'react'
import { cn } from 'cn'

/**
 * Единый заголовок раздела: слева название и короткое пояснение, справа —
 * действия в одну строку. Держит одинаковый вертикальный ритм и левую ось на
 * всех страницах админки (раньше каждая страница собирала шапку по-своему:
 * кнопки переносились под заголовок, пояснения были разного размера).
 */
export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between', className)}>
      <div className="min-w-0">
        <h1 className="text-2xl leading-tight font-semibold tracking-tight">{title}</h1>
        {description ? (
          <p className="mt-1 max-w-3xl text-sm text-pretty text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">{actions}</div>
      ) : null}
    </div>
  )
}
