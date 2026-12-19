import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios'

export interface ApiUser {
  id: string
  email: string
  firstName: string
  lastName: string
  role: 'ADMIN' | 'OPERATOR' | 'VIEWER' | 'AUDITOR' | 'API_TOKEN'
  mfaEnabled: boolean
  mfaPending: boolean
  permissions: string[]
  authType: 'session' | 'api_token'
}

/**
 * Access-JWT хранится ТОЛЬКО в памяти вкладки (ADR-0002), не в localStorage.
 * Refresh-токен — HttpOnly-cookie (Path=/api/auth), которую браузер шлёт на
 * /api/auth/refresh. При 401 интерцептор один раз обновляет токен и повторяет запрос.
 */
let accessToken: string | null = null

export function getToken(): string | null {
  return accessToken
}

export function setToken(token: string | null) {
  accessToken = token
}

export function clearToken() {
  accessToken = null
}

export const api = axios.create({ baseURL: '/api', withCredentials: true })

export interface RefreshResult {
  accessToken: string
  expiresIn: number
  user: ApiUser
}

let refreshPromise: Promise<RefreshResult | null> | null = null

/** POST /api/auth/refresh (single-flight). Возвращает новую сессию или null. */
export async function refreshSession(): Promise<RefreshResult | null> {
  if (!refreshPromise) {
    refreshPromise = axios
      .post<RefreshResult>('/api/auth/refresh', {}, { withCredentials: true })
      .then((res) => {
        setToken(res.data.accessToken)
        return res.data
      })
      .catch(() => {
        clearToken()
        return null
      })
      .finally(() => {
        refreshPromise = null
      })
  }
  return refreshPromise
}

api.interceptors.request.use((config) => {
  if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`
  return config
})

type RetryConfig = InternalAxiosRequestConfig & { _retry?: boolean }

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const config = error.config as RetryConfig | undefined
    const status = error.response?.status
    const url = config?.url ?? ''
    if (status === 401 && config && !config._retry && !url.startsWith('/auth/')) {
      config._retry = true
      const refreshed = await refreshSession()
      if (refreshed?.accessToken) {
        config.headers.Authorization = `Bearer ${refreshed.accessToken}`
        return api(config)
      }
      window.dispatchEvent(new Event('hmf:unauthorized'))
    }
    return Promise.reject(error)
  },
)

export function errorMessage(err: unknown, fallback = 'Произошла ошибка'): string {
  const e = err as AxiosError<{ message?: string | string[]; code?: string }>
  const msg = e?.response?.data?.message
  if (Array.isArray(msg)) return msg.join('; ')
  return msg ?? fallback
}

/** Скачивание защищённого файла через authenticated-клиент (Blob + временная ссылка). */
export async function downloadFile(path: string, filename: string) {
  const response = await api.get(path, { responseType: 'blob' })
  const url = URL.createObjectURL(response.data)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
