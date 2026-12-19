import { useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  CheckCircle2,
  XCircle,
  ArrowLeft,
  Eye,
  EyeOff,
  Globe,
  Monitor,
} from 'lucide-react'
import { toast } from 'sonner'

const CAMPAIGN_STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Черновик',
  SCHEDULED: 'Запланирована',
  RUNNING: 'Запущена',
  PAUSED: 'На паузе',
  FINISHED: 'Завершена',
  FAILED: 'Ошибка',
}

type ActionType =
  | 'EMAIL_SENT'
  | 'EMAIL_OPENED'
  | 'LINK_CLICKED'
  | 'FORM_SUBMITTED'
  | 'WARNING_VIEWED'
  | 'COURSE_VIEWED'
  | 'NOTIFICATION_SENT'
  | 'REPORTED_PHISHING'

interface Action {
  type: ActionType
  occurred: boolean
  at: string | null
  ipAddress: string | null
  ipMasked?: string | null
  userAgent: string | null
  isSuspiciousAutomated: boolean | null
  geo?: {
    internal: boolean
    country: string | null
    region: string | null
    city: string | null
  } | null
}

interface CapturedVariant {
  fieldName: string
  valueHash: string
  firstSeenAt: string
  credentialId: string
}

interface CampaignHistory {
  targetId: string
  campaignId: string
  campaignName: string
  campaignStatus: string
  reviewStatus: string
  notifiedAt: string | null
  actions: Action[]
  capturedVariants: CapturedVariant[]
}

interface EmployeeDetail {
  employeeId: string
  email: string
  fullName: string
  department: string | null
  position: string | null
  groups: string[]
  campaigns: CampaignHistory[]
}

const ACTION_LABEL: Record<ActionType, string> = {
  EMAIL_SENT: 'Письмо отправлено',
  EMAIL_OPENED: 'Письмо открыто',
  LINK_CLICKED: 'Переход по ссылке',
  FORM_SUBMITTED: 'Форма отправлена',
  WARNING_VIEWED: 'Страница предупреждения',
  COURSE_VIEWED: 'Курс обучения пройден',
  NOTIFICATION_SENT: 'Письмо после кампании',
  REPORTED_PHISHING: 'Сообщил о фишинге',
}

interface EmployeeTimelineEvent {
  id: string
  type: string
  createdAt: string
  ip: string | null
  geo: { internal: boolean; country: string | null; region: string | null; city: string | null }
  campaignId: string
  campaignName: string
  targetId: string
  credentials: { id: string; fieldName: string }[]
}

interface EmployeeTimelineResponse {
  events: EmployeeTimelineEvent[]
  total: number
  campaigns: {
    targetId: string
    campaignId: string
    campaignName: string
    campaignStatus: string
    reviewStatus: string
    notifiedAt: string | null
  }[]
}

const REVIEW_LABEL: Record<string, string> = {
  UNREVIEWED: 'Не проверен',
  ACTIVE: 'Пароль активен',
  INACTIVE: 'Пароль неактивен',
}

export default function EmployeeDetailPage() {
  const { id } = useParams<{ id: string }>()

  const { data, isLoading } = useQuery({
    queryKey: ['employees', id, 'detail'],
    queryFn: () => api.get<EmployeeDetail>(`/reports/employees/${id}/detail`).then((r) => r.data),
    enabled: !!id,
  })
  const { data: timeline } = useQuery({
    queryKey: ['employees', id, 'timeline'],
    queryFn: () =>
      api
        .get<EmployeeTimelineResponse>(`/employees/${id}/timeline`, { params: { pageSize: 50 } })
        .then((r) => r.data),
    enabled: !!id,
  })

  return (
    <div className="flex flex-col gap-6">
      <div>
        {/* -mx-2 компенсирует px-2, чтобы текст остался на исходном месте,
            а тап-зона выросла до стандартных 44px (было 20px по высоте). */}
        <Link
          to="/employees"
          className="-mx-2 mb-1 inline-flex min-h-11 items-center gap-1 px-2 text-sm text-muted-foreground hover:underline"
        >
          <ArrowLeft className="size-3.5" />
          Назад к сотрудникам
        </Link>
        {isLoading ? (
          <Skeleton className="h-8 w-64" />
        ) : (
          <>
            <h1 className="text-2xl leading-tight font-semibold tracking-tight">{data?.fullName}</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {data?.email}
              {data?.department ? ` · ${data.department}` : ''}
              {data?.position ? ` · ${data.position}` : ''}
            </p>
            {data && data.groups.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {data.groups.map((g) => (
                  <Badge key={g} variant="secondary">
                    {g}
                  </Badge>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {timeline && timeline.events.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Лента активности по всем кампаниям</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col divide-y">
              {timeline.events.slice(0, 50).map((ev) => (
                <li
                  key={ev.id}
                  className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">
                      {ACTION_LABEL[ev.type as ActionType] ?? ev.type}
                    </span>
                    <Link
                      to={`/campaigns/${ev.campaignId}`}
                      className="max-w-[260px] truncate text-xs text-muted-foreground hover:underline"
                    >
                      {ev.campaignName}
                    </Link>
                    {ev.credentials.length > 0 && (
                      <Badge variant="outline">
                        полей: {ev.credentials.map((c) => c.fieldName).join(', ')}
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span className="tabular-nums">{new Date(ev.createdAt).toLocaleString('ru-RU')}</span>
                    <span>
                      {ev.geo.internal
                        ? 'Внутренняя сеть'
                        : [ev.geo.city, ev.geo.country].filter(Boolean).join(', ') || 'Гео нет'}
                    </span>
                    {ev.ip && <span className="tabular-nums">{ev.ip}</span>}
                    <Link
                      to={`/campaigns/${ev.campaignId}/participants/${ev.targetId}`}
                      className="text-primary hover:underline"
                    >
                      Активность
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
            {timeline.total > timeline.events.length && (
              <p className="mt-3 text-xs text-muted-foreground">
                Показаны последние {timeline.events.length} из {timeline.total} событий.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {isLoading && <Skeleton className="h-64 w-full" />}
      {!isLoading && data?.campaigns.length === 0 && (
        <p className="text-muted-foreground">Этот сотрудник ещё не участвовал в кампаниях.</p>
      )}
      {data?.campaigns.map((campaign) => (
        <CampaignHistoryCard key={campaign.targetId} campaign={campaign} />
      ))}
    </div>
  )
}

function CampaignHistoryCard({ campaign }: { campaign: CampaignHistory }) {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <Link to={`/campaigns/${campaign.campaignId}`} className="hover:underline">
              {campaign.campaignName}
            </Link>
            <Badge variant="outline">{CAMPAIGN_STATUS_LABEL[campaign.campaignStatus] ?? campaign.campaignStatus}</Badge>
            <Badge
              variant={
                campaign.reviewStatus === 'ACTIVE'
                  ? 'destructive'
                  : campaign.reviewStatus === 'INACTIVE'
                    ? 'secondary'
                    : 'outline'
              }
            >
              {REVIEW_LABEL[campaign.reviewStatus] ?? campaign.reviewStatus}
            </Badge>
          </CardTitle>
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<Link to={`/campaigns/${campaign.campaignId}/participants/${campaign.targetId}`} />}
          >
            Лента активности
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-col divide-y">
          {campaign.actions.map((action) => (
            <ActionRow key={action.type} action={action} />
          ))}
        </div>

        {campaign.capturedVariants.length > 0 && (
          <div className="mt-2 rounded-lg border border-warning/40 bg-warning/5 p-3">
            <div className="mb-2 text-sm font-medium">
              Введено уникальных вариантов: {campaign.capturedVariants.length}
            </div>
            <div className="flex flex-col gap-2">
              {campaign.capturedVariants.map((variant) => (
                <CredentialRevealRow
                  key={variant.valueHash}
                  campaignId={campaign.campaignId}
                  variant={variant}
                />
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function ActionRow({ action }: { action: Action }) {
  return (
    <div className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-2">
        {action.occurred ? (
          <CheckCircle2 className="size-4 shrink-0 text-success" />
        ) : (
          <XCircle className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className={action.occurred ? 'font-medium' : 'text-muted-foreground'}>
          {ACTION_LABEL[action.type]}
        </span>
        {action.isSuspiciousAutomated && (
          <Badge variant="outline" className="text-xs">
            похоже на сканер
          </Badge>
        )}
      </div>
      {action.occurred && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <span>{new Date(action.at!).toLocaleString('ru-RU')}</span>
          {action.geo && (
            <span>
              {action.geo.internal
                ? 'Внутренняя сеть'
                : [action.geo.city, action.geo.country].filter(Boolean).join(', ') || 'Гео нет'}
            </span>
          )}
          {action.ipAddress && (
            <span className="flex items-center gap-1 tabular-nums">
              <Globe className="size-3.5" />
              {action.ipAddress}
            </span>
          )}
          {action.userAgent && (
            <span className="flex max-w-[280px] items-center gap-1 truncate" title={action.userAgent}>
              <Monitor className="size-3.5 shrink-0" />
              {action.userAgent}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function CredentialRevealRow({ campaignId, variant }: { campaignId: string; variant: CapturedVariant }) {
  const [revealed, setRevealed] = useState<string | null>(null)

  const revealMutation = useMutation({
    mutationFn: () =>
      api
        .get<{ fieldName: string; value: string }>(`/campaigns/${campaignId}/events/credentials/${variant.credentialId}`)
        .then((r) => r.data),
    onSuccess: (result) => setRevealed(result.value),
    onError: (err: any) => toast.error(err.response?.data?.message ?? 'Не удалось расшифровать значение'),
  })

  return (
    <div className="flex items-center justify-between gap-2 rounded-md bg-background px-3 py-2 text-sm">
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground">{variant.fieldName}:</span>
        {revealed !== null ? (
          <code className="rounded bg-muted px-1.5 py-0.5">{revealed}</code>
        ) : (
          <span className="text-muted-foreground">••••••••</span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {new Date(variant.firstSeenAt).toLocaleString('ru-RU')}
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => (revealed !== null ? setRevealed(null) : revealMutation.mutate())}
          disabled={revealMutation.isPending}
        >
          {revealed !== null ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
          {revealed !== null ? 'Скрыть' : 'Показать'}
        </Button>
      </div>
    </div>
  )
}
