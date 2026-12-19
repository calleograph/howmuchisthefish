import { useEffect, useState } from 'react'
import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useAuth, hasPermission } from '@/hooks/use-auth'
import { useBranding } from '@/hooks/use-branding'
import { Button } from '@/components/ui/button'
import {
  LayoutDashboard,
  Users,
  Mail,
  FileText,
  Megaphone,
  BarChart3,
  Settings,
  ShieldCheck,
  LogOut,
  Menu,
  X,
  Globe,
  GraduationCap,
  ScrollText,
  UserCog,
  Ban,
  KeyRound,
} from 'lucide-react'
import { cn } from '@/lib/utils'

const NAV_ITEMS = [
  { to: '/', label: 'Обзор', icon: LayoutDashboard, end: true, permission: 'analytics:read' },
  { to: '/campaigns', label: 'Кампании', icon: Megaphone, permission: 'campaigns:read' },
  { to: '/employees', label: 'Сотрудники', icon: Users, permission: 'employees:read' },
  { to: '/blocklist', label: 'Чёрный список', icon: Ban, permission: 'campaigns:read' },
  { to: '/templates', label: 'Шаблоны писем', icon: Mail, permission: 'content:read' },
  { to: '/pages', label: 'Учебные страницы', icon: FileText, permission: 'content:read' },
  { to: '/training-courses', label: 'Обучение', icon: GraduationCap, permission: 'content:read' },
  { to: '/domains', label: 'Домены', icon: Globe, permission: 'domains:read' },
  { to: '/reports', label: 'Аналитика', icon: BarChart3, permission: 'analytics:read' },
  { to: '/users', label: 'Пользователи', icon: UserCog, permission: 'users:read' },
  { to: '/audit-logs', label: 'Журнал аудита', icon: ScrollText, permission: 'audit:read' },
  { to: '/settings', label: 'Настройки', icon: Settings, permission: 'settings:read' },
]

export function roleLabel(role?: string) {
  switch (role) {
    case 'ADMIN':
      return 'Администратор'
    case 'OPERATOR':
      return 'Оператор'
    case 'VIEWER':
      return 'Наблюдатель'
    case 'AUDITOR':
      return 'Аудитор'
    case 'API_TOKEN':
      return 'API-токен'
    default:
      return role ?? ''
  }
}

export default function AppLayout() {
  const { user, logout } = useAuth()
  const { branding } = useBranding()
  const navigate = useNavigate()
  const [mobileNavOpen, setMobileNavOpen] = useState(false)

  useEffect(() => {
    document.title = branding.title
  }, [branding.title])

  const items = NAV_ITEMS.filter((item) => hasPermission(user, item.permission))

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      'flex min-h-[44px] items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
      isActive
        ? 'bg-sidebar-accent text-sidebar-accent-foreground'
        : 'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
    )

  const userBlock = (
    <div className="flex flex-col gap-2 border-t pt-4">
      <button
        type="button"
        onClick={() => {
          setMobileNavOpen(false)
          navigate('/security')
        }}
        className="flex items-start gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-sidebar-accent"
        title="Безопасность аккаунта"
      >
        <KeyRound className="mt-0.5 size-4 shrink-0 opacity-70" />
        <span className="min-w-0">
          <span className="block truncate font-medium">{user?.email}</span>
          <span className="text-muted-foreground">{roleLabel(user?.role)}</span>
        </span>
      </button>
      <Button variant="ghost" className="min-h-[44px] justify-start gap-2" onClick={() => void logout()}>
        <LogOut className="size-4" />
        Выйти
      </Button>
    </div>
  )

  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      <header className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b bg-sidebar px-4 py-3 lg:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <ShieldCheck className="size-6 shrink-0 text-sidebar-primary" />
          <span className="min-w-0 truncate font-semibold">{branding.title}</span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="min-h-[44px] min-w-[44px] shrink-0"
          onClick={() => setMobileNavOpen((v) => !v)}
          aria-label="Меню"
        >
          {mobileNavOpen ? <X className="size-5" /> : <Menu className="size-5" />}
        </Button>
      </header>

      {mobileNavOpen && (
        <nav className="flex flex-col gap-1 border-b bg-sidebar px-4 py-4 lg:hidden">
          {items.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} onClick={() => setMobileNavOpen(false)} className={navLinkClass}>
              <item.icon className="size-4" />
              {item.label}
            </NavLink>
          ))}
          {userBlock}
        </nav>
      )}

      <aside className="hidden w-60 shrink-0 flex-col border-r bg-sidebar px-4 py-6 lg:sticky lg:top-0 lg:flex lg:h-screen lg:self-start lg:overflow-y-auto">
        <div className="mb-8 flex items-center gap-2 px-2">
          <ShieldCheck className="size-6 text-sidebar-primary" />
          <span className="min-w-0 font-semibold leading-tight break-words">{branding.title}</span>
        </div>
        <nav className="flex flex-col gap-1">
          {items.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={navLinkClass}>
              <item.icon className="size-4" />
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto">{userBlock}</div>
      </aside>

      <main className="min-w-0 flex-1 bg-background p-4 sm:p-6 lg:p-8">
        <Outlet />
      </main>
    </div>
  )
}
