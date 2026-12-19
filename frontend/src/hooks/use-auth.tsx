import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { api, clearToken, refreshSession, setToken, type ApiUser } from '@/lib/api'

interface AuthContext {
  user: ApiUser | null
  loading: boolean
  login: (email: string, password: string, totp?: string) => Promise<ApiUser>
  logout: () => Promise<void>
  /** Перечитывает сессию (после включения TOTP и т.п.). */
  reloadSession: () => Promise<ApiUser | null>
  hasPermission: (permission: string) => boolean
}

const AuthCtx = createContext<AuthContext | null>(null)

export function hasPermission(user: ApiUser | null, permission: string): boolean {
  if (!user) return false
  if (user.permissions.includes('*') || user.permissions.includes(permission)) return true
  const [group] = permission.split(':')
  return user.permissions.includes(`${group}:*`)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<ApiUser | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    refreshSession()
      .then((res) => {
        if (!cancelled) setUser(res?.user ?? null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    const onUnauthorized = () => setUser(null)
    window.addEventListener('hmf:unauthorized', onUnauthorized)
    return () => {
      cancelled = true
      window.removeEventListener('hmf:unauthorized', onUnauthorized)
    }
  }, [])

  const login = useCallback(async (email: string, password: string, totp?: string) => {
    const res = await api.post<{ accessToken: string; user: ApiUser }>('/auth/login', {
      email,
      password,
      totp: totp || undefined,
    })
    setToken(res.data.accessToken)
    // keepalive-совместимая точка: токен уже в памяти, профиль из ответа логина
    setUser(res.data.user)
    return res.data.user
  }, [])

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout')
    } catch {
      /* сессия могла уже истечь */
    }
    clearToken()
    setUser(null)
  }, [])

  const reloadSession = useCallback(async () => {
    const res = await refreshSession()
    if (res?.user) {
      setUser(res.user)
      return res.user
    }
    setUser(null)
    return null
  }, [])

  const checkPermission = useCallback((permission: string) => hasPermission(user, permission), [user])

  return (
    <AuthCtx.Provider
      value={{ user, loading, login, logout, reloadSession, hasPermission: checkPermission }}
    >
      {children}
    </AuthCtx.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthCtx)
  if (!ctx) throw new Error('useAuth должен использоваться внутри AuthProvider')
  return ctx
}
