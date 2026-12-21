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

const NAV_SECTIONS: Array<{
  title: string
  items: Array<{
    to: string
    label: string
    icon: typeof LayoutDashboard
    permission: string
    end?: boolean
  }>
}> = [
  {
    title: 'Работа',
    items: [
      { to: '/', label: 'Обзор', icon: LayoutDashboard, end: true, permission: 'analytics:read' },
      { to: '/campaigns', label: 'Кампании', icon: Megaphone, permission: 'campaigns:read' },
      { to: '/employees', label: 'Сотрудники', icon: Users, permission: 'employees:read' },
      { to: '/blocklist', label: 'Чёрный список', icon: Ban, permission: 'campaigns:read' },
    ],
  },
  {
    title: 'Контент',
    items: [
      { to: '/templates', label: 'Шаблоны писем', icon: Mail, permission: 'content:read' },
      { to: '/pages', label: 'Страницы для писем', icon: FileText, permission: 'content:read' },
      { to: '/training-courses', label: 'Обучение', icon: GraduationCap, permission: 'content:read' },
      { to: '/domains', label: 'Домены', icon: Globe, permission: 'domains:read' },
    ],
  },
  {
    title: 'Аналитика',
    items: [
      { to: '/reports', label: 'Отчёты и срезы', icon: BarChart3, permission: 'analytics:read' },
    ],
  },
  {
    title: 'Система',
    items: [
      { to: '/users', label: 'Пользователи', icon: UserCog, permission: 'users:read' },
      { to: '/audit-logs', label: 'Журнал аудита', icon: ScrollText, permission: 'audit:read' },
      { to: '/settings', label: 'Настройки', icon: Settings, permission: 'settings:read' },
    ],
  },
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

  const sections = NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter((item) => hasPermission(user, item.permission)),
  })).filter((section) => section.items.length > 0)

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
      <a
        href="#main-content"
        className="sr-only z-50 rounded-md bg-background px-3 py-2 text-sm font-medium shadow focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Перейти к содержимому
      </a>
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
        <nav aria-label="Основная навигация" className="flex flex-col gap-4 border-b bg-sidebar px-4 py-4 lg:hidden">
          {sections.map((section) => (
            <div key={section.title} className="flex flex-col gap-1">
              <div className="px-3 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                {section.title}
              </div>
              {section.items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end} onClick={() => setMobileNavOpen(false)} className={navLinkClass}>
                  <item.icon className="size-4" />
                  {item.label}
                </NavLink>
              ))}
            </div>
          ))}
          {userBlock}
        </nav>
      )}

      <aside className="hidden w-60 shrink-0 flex-col border-r bg-sidebar px-4 py-6 lg:sticky lg:top-0 lg:flex lg:h-screen lg:self-start lg:overflow-y-auto">
        <div className="mb-8 flex items-center gap-2 px-2">
          <ShieldCheck className="size-6 text-sidebar-primary" />
          <span className="min-w-0 font-semibold leading-tight break-words">{branding.title}</span>
        </div>
        <nav aria-label="Основная навигация" className="flex flex-1 flex-col gap-5 overflow-y-auto">
          {sections.map((section) => (
            <div key={section.title} className="flex flex-col gap-1">
              <div className="px-3 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                {section.title}
              </div>
              {section.items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end} className={navLinkClass}>
                  <item.icon className="size-4" />
                  {item.label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="mt-4">{userBlock}</div>
      </aside>

      <main id="main-content" tabIndex={-1} className="min-w-0 flex-1 bg-background p-4 outline-none sm:p-6 lg:p-8">
        <Outlet />
      </main>
    </div>
  )
}
