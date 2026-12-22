import { Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

const ITEMS: { title: string; text: string }[] = [
  {
    title: 'Период',
    text: 'Все показатели считаются по дате события CampaignEvent.createdAt в UTC. По умолчанию срезы по группам и сотрудникам строятся за последние 30 дней; «Всё время» — все данные без ограничения по дате.',
  },
  {
    title: 'Инцидент',
    text: 'Инцидент — уникальная пара «цель (сотрудник) + кампания», в рамках которой сотрудник перешёл по ссылке или отправил данные формы. Повторные события в той же кампании считаются одним инцидентом.',
  },
  {
    title: 'Rate группы',
    text: 'Цели группы с инцидентом / активные участники группы (включая вложенные группы) × 100%.',
  },
  {
    title: 'Δ (дельта)',
    text: 'Разница с предыдущим периодом равной длины: для групп — в процентных пунктах (rate − prevRate), для сотрудников — в количестве инцидентов. Для «Всё время» предыдущего периода нет — Δ = 0.',
  },
  {
    title: 'Доля',
    text: 'Инциденты сущности (группы или сотрудника) / все инциденты периода × 100%.',
  },
  {
    title: 'Rate сотрудника',
    text: 'Инциденты сотрудника / полученные им кампании × 100%.',
  },
  {
    title: 'Покрытие сотрудников',
    text: 'Цели, которым отправлено хотя бы одно письмо (sentTargets) / активные сотрудники × 100%.',
  },
  {
    title: 'Время реакции',
    text: 'Медиана минут от отправки письма до первого перехода по ссылке и до первой жалобы на фишинг; отдельно показывается число наблюдений. Если наблюдений нет — «—».',
  },
  {
    title: 'Повторные нарушители',
    text: 'Сотрудники, у которых есть инциденты как минимум в двух разных кампаниях за период.',
  },
  {
    title: 'Экспорт сводки по кампаниям',
    text: 'CSV содержит статистику только по завершённым кампаниям (статус FINISHED) за выбранный период или за всё время; незавершённые кампании в файл не попадают.',
  },
]

export function MethodologyDialog() {
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button variant="outline" className="min-h-11">
            <Info className="size-4" />
            Как считается
          </Button>
        }
      />
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Как считается аналитика</DialogTitle>
          <DialogDescription>
            Краткая методика расчёта показателей периода.
          </DialogDescription>
        </DialogHeader>
        <dl className="flex flex-col gap-3">
          {ITEMS.map((item) => (
            <div key={item.title} className="flex flex-col gap-0.5">
              <dt className="font-medium text-foreground">{item.title}</dt>
              <dd className="text-sm text-muted-foreground">{item.text}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  )
}
