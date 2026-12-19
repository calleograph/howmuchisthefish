import { useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, errorMessage } from '@/lib/api'
import { useBranding } from '@/hooks/use-branding'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

export default function ResetPasswordPage() {
  const [searchParams] = useSearchParams()
  const { branding } = useBranding()
  const [token, setToken] = useState(searchParams.get('token') ?? '')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (password !== confirm) {
      setError('Пароли не совпадают')
      return
    }
    if (password.length < 10) {
      setError('Пароль должен быть не короче 10 символов')
      return
    }
    setSubmitting(true)
    try {
      await api.post('/auth/reset-password', { token: token.trim(), newPassword: password })
      setDone(true)
    } catch (err) {
      setError(errorMessage(err, 'Не удалось сбросить пароль'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted p-4">
      <Card className="w-full max-w-[420px]">
        <CardHeader>
          <CardTitle>{branding.title}</CardTitle>
          <CardDescription>Установка нового пароля</CardDescription>
        </CardHeader>
        <CardContent>
          {done ? (
            <div className="flex flex-col gap-4">
              <p className="text-sm">Пароль изменён. Теперь вы можете войти с новым паролем.</p>
              <Link to="/login">
                <Button className="w-full">Перейти ко входу</Button>
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              {!searchParams.get('token') && (
                <div className="flex flex-col gap-2">
                  <Label htmlFor="token">Код из ссылки сброса</Label>
                  <Input id="token" value={token} onChange={(e) => setToken(e.target.value)} required />
                </div>
              )}
              <div className="flex flex-col gap-2">
                <Label htmlFor="new-password">Новый пароль</Label>
                <Input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
                <p className="text-xs text-muted-foreground">Минимум 10 символов</p>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="confirm-password">Повторите пароль</Label>
                <Input
                  id="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  required
                />
              </div>
              {error && <p className="text-sm text-destructive">{error}</p>}
              <Button type="submit" disabled={submitting || !token || !password}>
                {submitting ? 'Сохранение…' : 'Сохранить пароль'}
              </Button>
              <Link to="/login" className="text-center text-sm text-muted-foreground hover:underline">
                Вернуться ко входу
              </Link>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
