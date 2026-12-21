import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from '@/components/ui/sonner'
import { AuthProvider } from '@/hooks/use-auth'
import ProtectedRoute from '@/components/ProtectedRoute'
import AppLayout from '@/components/layout/AppLayout'
import LoginPage from '@/pages/LoginPage'
import ResetPasswordPage from '@/pages/ResetPasswordPage'

// Ленивая загрузка тяжёлых страниц (code-splitting, ADR-0001): первый бандл
// меньше, редакторы и графики грузятся по требованию.
const DashboardPage = lazy(() => import('@/pages/DashboardPage'))
const EmployeesPage = lazy(() => import('@/pages/EmployeesPage'))
const EmployeeDetailPage = lazy(() => import('@/pages/EmployeeDetailPage'))
const TemplatesPage = lazy(() => import('@/pages/TemplatesPage'))
const PagesPage = lazy(() => import('@/pages/PagesPage'))
const PageEditorPage = lazy(() => import('@/pages/PageEditorPage'))
const DomainsPage = lazy(() => import('@/pages/DomainsPage'))
const CampaignsPage = lazy(() => import('@/pages/CampaignsPage'))
const CampaignWizardPage = lazy(() => import('@/pages/CampaignWizardPage'))
const CampaignDetailPage = lazy(() => import('@/pages/CampaignDetailPage'))
const ParticipantTimelinePage = lazy(() => import('@/pages/ParticipantTimelinePage'))
const ReportsPage = lazy(() => import('@/pages/ReportsPage'))
const DashboardGroupsPage = lazy(() => import('@/pages/DashboardGroupsPage'))
const DashboardUsersPage = lazy(() => import('@/pages/DashboardUsersPage'))
const SettingsPage = lazy(() => import('@/pages/SettingsPage'))
const SecurityPage = lazy(() => import('@/pages/SecurityPage'))
const UsersPage = lazy(() => import('@/pages/UsersPage'))
const AuditLogPage = lazy(() => import('@/pages/AuditLogPage'))
const TrainingPage = lazy(() => import('@/pages/TrainingPage'))
const BlocklistPage = lazy(() => import('@/pages/BlocklistPage'))

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 10_000 } },
})

const loading = <div className="p-6 text-sm text-muted-foreground">Загрузка…</div>

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <Suspense fallback={loading}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/reset-password" element={<ResetPasswordPage />} />
              <Route
                path="/"
                element={
                  <ProtectedRoute>
                    <AppLayout />
                  </ProtectedRoute>
                }
              >
                <Route index element={<DashboardPage />} />
                <Route path="employees" element={<ProtectedRoute permission="employees:read"><EmployeesPage /></ProtectedRoute>} />
                <Route path="employees/:id" element={<ProtectedRoute permission="employees:read"><EmployeeDetailPage /></ProtectedRoute>} />
                <Route path="blocklist" element={<ProtectedRoute permission="campaigns:read"><BlocklistPage /></ProtectedRoute>} />
                <Route path="templates" element={<ProtectedRoute permission="content:read"><TemplatesPage /></ProtectedRoute>} />
                <Route path="pages" element={<ProtectedRoute permission="content:read"><PagesPage /></ProtectedRoute>} />
                <Route path="pages/new" element={<ProtectedRoute permission="content:manage"><PageEditorPage /></ProtectedRoute>} />
                <Route path="pages/:id/edit" element={<ProtectedRoute permission="content:read"><PageEditorPage /></ProtectedRoute>} />
                <Route path="training-courses" element={<ProtectedRoute permission="content:read"><TrainingPage /></ProtectedRoute>} />
                <Route path="domains" element={<ProtectedRoute permission="domains:read"><DomainsPage /></ProtectedRoute>} />
                <Route path="campaigns" element={<ProtectedRoute permission="campaigns:read"><CampaignsPage /></ProtectedRoute>} />
                <Route path="campaigns/new" element={<ProtectedRoute permission="campaigns:manage"><CampaignWizardPage /></ProtectedRoute>} />
                <Route path="campaigns/:id/edit" element={<ProtectedRoute permission="campaigns:manage"><CampaignWizardPage /></ProtectedRoute>} />
                <Route path="campaigns/:id" element={<ProtectedRoute permission="campaigns:read"><CampaignDetailPage /></ProtectedRoute>} />
                <Route path="campaigns/:campaignId/participants/:targetId" element={<ProtectedRoute permission="campaigns:read"><ParticipantTimelinePage /></ProtectedRoute>} />
                <Route path="reports" element={<ProtectedRoute permission="analytics:read"><ReportsPage /></ProtectedRoute>} />
                <Route path="dashboard/groups" element={<ProtectedRoute permission="analytics:read"><DashboardGroupsPage /></ProtectedRoute>} />
                <Route path="dashboard/users" element={<ProtectedRoute permission="analytics:read"><DashboardUsersPage /></ProtectedRoute>} />
                <Route path="users" element={<ProtectedRoute permission="users:read"><UsersPage /></ProtectedRoute>} />
                <Route path="audit-logs" element={<ProtectedRoute permission="audit:read"><AuditLogPage /></ProtectedRoute>} />
                <Route path="settings" element={<ProtectedRoute permission="settings:read"><SettingsPage /></ProtectedRoute>} />
                <Route path="security" element={<SecurityPage />} />
              </Route>
            </Routes>
          </Suspense>
        </BrowserRouter>
        <Toaster />
      </AuthProvider>
    </QueryClientProvider>
  )
}
