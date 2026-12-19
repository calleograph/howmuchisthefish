import { Navigate, useLocation } from 'react-router-dom'
import { useAuth } from '@/hooks/use-auth'

export default function ProtectedRoute({
  children,
  permission,
}: {
  children: React.ReactNode
  permission?: string
}) {
  const { user, loading, hasPermission } = useAuth()
  const location = useLocation()
  if (loading) return null
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  // Токен с mfaPending (ADMIN без TOTP при REQUIRE_MFA_FOR_ADMINS) пускает только на /security.
  if (user.mfaPending && location.pathname !== '/security') {
    return <Navigate to="/security" replace />
  }
  if (permission && !hasPermission(permission)) {
    return (
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">Доступ запрещён</h1>
        <p className="text-muted-foreground">У вашей роли нет прав на этот раздел.</p>
      </div>
    )
  }
  return <>{children}</>
}
