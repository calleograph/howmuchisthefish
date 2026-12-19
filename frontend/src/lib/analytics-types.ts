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
  funnel: AnalyticsFunnelStage[]
  departments: AnalyticsDepartment[]
  countries: AnalyticsCountry[]
  cities: AnalyticsCity[]
  points: AnalyticsCity[]
  geoSummary: { internalEvents: number; locatedEvents: number; unlocatedEvents: number }
  compromised: AnalyticsCompromisedRow[]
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

export interface OverviewAnalytics extends AnalyticsData {
  totals: { campaigns: number; employees: number; targets: number }
}

export const REVIEW_STATUS_LABEL: Record<string, string> = {
  UNREVIEWED: 'Не проверен',
  ACTIVE: 'Пароль активен',
  INACTIVE: 'Пароль неактивен',
}
