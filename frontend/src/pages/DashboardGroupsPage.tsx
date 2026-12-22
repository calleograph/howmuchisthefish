import { Link } from 'react-router-dom'
import { PageHeader } from '@/components/PageHeader'
import { Button } from '@/components/ui/button'
import { MethodologyDialog } from '@/components/analytics/MethodologyDialog'
import { PeriodSelector } from '@/components/analytics/PeriodSelector'
import { buildPeriodQuery, usePeriodParams } from '@/components/analytics/period'
import { GroupStatsTable } from '@/components/analytics/GroupStatsTable'

export default function DashboardGroupsPage() {
  const { from, to, setPeriod } = usePeriodParams({ defaultDays: 30 })
  const all = !from && !to

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Инциденты по группам"
        description="Rate, динамика и доля инцидентов по группам за период (включая вложенные группы)"
        actions={
          <>
            <MethodologyDialog />
            <Button
              variant="outline"
              className="min-h-11"
              nativeButton={false}
              render={<Link to={`/dashboard/users${buildPeriodQuery(from, to)}`} />}
            >
              По сотрудникам
            </Button>
          </>
        }
      />

      <PeriodSelector value={{ from, to }} onChange={setPeriod} allowAll />

      <GroupStatsTable from={from} to={to} all={all} />
    </div>
  )
}
