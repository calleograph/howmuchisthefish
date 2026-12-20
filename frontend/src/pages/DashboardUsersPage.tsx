import { Link } from 'react-router-dom'
import { PageHeader } from '@/components/PageHeader'
import { buildPeriodQuery } from '@/components/analytics/period'
import { Button } from '@/components/ui/button'
import { MethodologyDialog } from '@/components/analytics/MethodologyDialog'
import { PeriodSelector } from '@/components/analytics/PeriodSelector'
import { usePeriodParams } from '@/components/analytics/period'
import { UserStatsTable } from '@/components/analytics/UserStatsTable'

export default function DashboardUsersPage() {
  const { from, to, setPeriod } = usePeriodParams({ defaultDays: 30 })

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Инциденты по сотрудникам"
        description="Инциденты, динамика и доля по сотрудникам за период"
        actions={
          <>
            <MethodologyDialog />
            <Button
              variant="outline"
              className="min-h-11"
              nativeButton={false}
              render={<Link to={`/dashboard/groups${buildPeriodQuery(from, to)}`} />}
            >
              По группам
            </Button>
          </>
        }
      />

      <PeriodSelector value={{ from, to }} onChange={setPeriod} />

      <UserStatsTable key={`${from}|${to}`} from={from} to={to} />
    </div>
  )
}
