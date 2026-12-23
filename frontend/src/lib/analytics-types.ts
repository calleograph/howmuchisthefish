export interface AnalyticsStages {
  key: string
  label: string
  value: number
}

export interface AnalyticsFunnelStage {
  stage: string
  label: string
  count: number
  percent: number
}

export interface AnalyticsDepartment {
  department: string
  total: number
  submitted: number
  clicked: number
  opened: number
  rate: number
}

export interface AnalyticsCountry {
  country: string
  events: number
  compromised: number
}

export interface AnalyticsCity {
  country: string | null
  region: string | null
  city: string | null
  lat: number | null
  lon: number | null
  events: number
  compromised: number
}

export interface AnalyticsCompromisedRow {
  targetId: string
  employeeId: string | null
  fullName: string
  email: string | null
  department: string
  city: string | null
  region: string | null
  country: string | null
  internal: boolean
  submittedAt: string
  ip: string | null
  reviewStatus: string
  credentials: { id: string; fieldName: string }[]
}

export interface AnalyticsData {
  totalTargets: number
  actions: {
    sent: number
    opened: number
    clicked: number
    submitted: number
    warningViewed: number
    courseViewed: number
    reportedPhishing: number
    notified: number
    compromised: number
  }
  stages: AnalyticsStages[]
  /** Сумма значений в stages (в обзоре — цели с отправленным письмом за период). */
  stagesTotal?: number
  funnel: AnalyticsFunnelStage[]
  departments: AnalyticsDepartment[]
  countries: AnalyticsCountry[]
  cities: AnalyticsCity[]
  points: AnalyticsCity[]
  geoSummary: { internalEvents: number; locatedEvents: number; unlocatedEvents: number }
  compromised: AnalyticsCompromisedRow[]
  /** Полное число записей «ввели данные» до ограничения массива compromised. */
  compromisedTotal?: number
  hotSpots: { cities: AnalyticsCity[]; departments: AnalyticsDepartment[] }
}

export interface CampaignAnalytics extends AnalyticsData {
  campaign: {
    id: string
    name: string
    status: string
    postCampaignNotify: boolean
    postCampaignAudience: string
    notificationsSentAt: string | null
    trainingCourseUrl: string | null
  }
}

export interface AnalyticsPeriod {
  from: string | null
  to: string | null
}

export interface AnalyticsSentPoint {
  period: string
  sent: number
}

export interface AnalyticsSentSeries {
  granularity: 'week' | 'month'
  points: AnalyticsSentPoint[]
}

export interface AnalyticsResponseTime {
  clickMedianMinutes: number | null
  reportMedianMinutes: number | null
  clickSamples: number
  reportSamples: number
}

export interface AnalyticsRepeatOffender {
  employeeId: string
  email: string | null
  fullName: string
  department: string | null
  incidents: number
  campaigns: number
  lastIncidentAt: string
}

export interface AnalyticsCoverage {
  sentTargets: number
  activeEmployees: number
  percent: number
}

export interface OverviewAnalytics extends AnalyticsData {
  totals: { campaigns: number; employees: number; targets: number }
  period: AnalyticsPeriod
  sentSeries: AnalyticsSentSeries
  responseTime: AnalyticsResponseTime
  repeatOffenders: AnalyticsRepeatOffender[]
  /** Полное число повторных нарушителей до ограничения массива repeatOffenders (100). */
  repeatOffendersTotal?: number
  coverage: AnalyticsCoverage
}

export interface GroupStatRow {
  groupId: string
  groupName: string
  parentGroupId: string | null
  activeMembers: number
  incidentTargets: number
  incidents: number
  rate: number
  prevRate: number
  delta: number
  share: number
}

export interface GroupStatsResponse {
  items: GroupStatRow[]
  total: number
  page: number
  pageSize: number
  period: AnalyticsPeriod
  totalIncidents: number
}

export type GroupStatSortBy =
  | 'groupName'
  | 'activeMembers'
  | 'incidentTargets'
  | 'incidents'
  | 'rate'
  | 'delta'
  | 'share'

export interface UserStatRow {
  employeeId: string
  email: string
  fullName: string
  department: string | null
  position: string | null
  isActive: boolean
  groups: string[]
  sent: number
  opened: number
  clicked: number
  submitted: number
  reportedPhishing: number
  incidents: number
  prevIncidents: number
  delta: number
  share: number
  rate: number
  campaignsReceived: number
}

export interface UserStatsResponse {
  items: UserStatRow[]
  total: number
  page: number
  pageSize: number
  period: AnalyticsPeriod
  totalIncidents: number
}

export type UserStatSortBy =
  | 'fullName'
  | 'email'
  | 'department'
  | 'incidents'
  | 'delta'
  | 'share'
  | 'rate'
  | 'sent'
  | 'opened'
  | 'clicked'
  | 'submitted'
  | 'reportedPhishing'

export type UserStatsFilter = 'sent' | 'opened' | 'clicked' | 'submitted' | 'reportedPhishing'

export const REVIEW_STATUS_LABEL: Record<string, string> = {
  UNREVIEWED: 'Не проверен',
  ACTIVE: 'Отмечен действующим',
  INACTIVE: 'Отмечен недействующим',
}

/** Пояснение для title/tooltip: статус ручной отметки, а не автоматической проверки пароля. */
export const REVIEW_STATUS_HINT: Record<string, string> = {
  UNREVIEWED:
    'Ручная отметка ещё не ставилась. Платформа не проверяет пароль против рабочей учётной записи.',
  ACTIVE:
    'Ручная отметка администратора: значение признано действующим. Автоматическая проверка не выполнялась.',
  INACTIVE:
    'Ручная отметка администратора: значение признано недействующим. Автоматическая проверка не выполнялась.',
}
