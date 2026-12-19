import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import axios from 'axios'
import { useAuth } from '@/hooks/use-auth'
import { useBranding } from '@/hooks/use-branding'
import { errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ShieldCheck } from 'lucide-react'

interface AuthMethods {
  local: boolean
  oidc: boolean
  passwordReset: boolean
}

export default function LoginPage() {
  const { login } = useAuth()
  const { branding } = useBranding()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const [methods, setMethods] = useState<AuthMethods>({ local: true, oidc: false, passwordReset: true })
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [totp, setTotp] = useState('')
  const [needsTotp, setNeedsTotp] = useState(searchParams.get('oidc') === 'mfa')
  const [error, setError] = useState<string | null>(
    searchParams.get('error') === 'oidc' ? 'Не удалось войти через корпоративный IdP' : null,
  )
  const [info, setInfo] = useState<string | null>(
    searchParams.get('oidc') === 'mfa'
      ? 'Войдите с кодом двухфакторной аутентификации'
      : null,
  )
  const [forgotMode, setForgotMode] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    axios
      .get<AuthMethods>('/api/auth/methods')
      .then((r) => setMethods(r.data))
      .catch(() => undefined)
  }, [])

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setInfo(null)
    setSubmitting(true)
    try {
      if (forgotMode) {
        await axios.post('/api/auth/forgot-password', { email })
        setInfo('Если такой пользователь существует, на его почту отправлена ссылка для сброса пароля.')
        setForgotMode(false)
        return
      }
      const user = await login(email, password, needsTotp ? totp : undefined)
      navigate(user.mfaPending ? '/security' : '/', { replace: true })
    } catch (err: any) {
      const data = err?.response?.data
      if (data?.code === 'TOTP_REQUIRED') {
        setNeedsTotp(true)
        setError('Введите код из приложения-аутентификатора')
      } else if (data?.code === 'TOTP_INVALID') {
        setNeedsTotp(true)
        setError('Неверный код двухфакторной аутентификации')
        setTotp('')
      } else {
        setError(errorMessage(err, 'Не удалось войти'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted p-4">
      <Card className="w-full max-w-[420px]">
        <CardHeader className="gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-6" style={{ color: branding.primaryColor }} />
            <div>
              <CardTitle>{branding.title}</CardTitle>
              <CardDescription>
                {forgotMode ? 'Восстановление доступа' : 'Вход в панель управления'}
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            {!forgotMode && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="password">Пароль</Label>
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
            )}
            {!forgotMode && needsTotp && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="totp">Код двухфакторной аутентификации</Label>
                <Input
                  id="totp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  placeholder="123456"
                  value={totp}
                  onChange={(e) => setTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  required
                />
              </div>
            )}
            {error && <p className="text-sm text-destructive">{error}</p>}
            {info && <p className="text-sm text-muted-foreground">{info}</p>}
            <Button type="submit" disabled={submitting} className="mt-2">
              {submitting
                ? 'Подождите…'
                : forgotMode
                  ? 'Отправить ссылку для сброса'
                  : 'Войти'}
            </Button>
          </form>

          {!forgotMode && methods.oidc && (
            <>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                или
                <span className="h-px flex-1 bg-border" />
              </div>
              <a href="/api/auth/oidc/login">
                <Button type="button" variant="outline" className="w-full">
                  Войти через корпоративный IdP (OIDC)
                </Button>
              </a>
            </>
          )}

          <div className="flex items-center justify-between text-sm pt-1">
            {methods.passwordReset && (
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground underline-offset-4 hover:underline"
                onClick={() => {
                  setForgotMode((v) => !v)
                  setError(null)
                  setInfo(null)
                }}
              >
                {forgotMode ? 'Назад ко входу' : 'Забыли пароль?'}
              </button>
            )}
            <Link to="/reset-password" className="text-muted-foreground hover:text-foreground underline-offset-4 hover:underline">
              Ввести код сброса
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
