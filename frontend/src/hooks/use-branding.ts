import { useQuery } from '@tanstack/react-query'
import axios from 'axios'

export interface Branding {
  title: string
  primaryColor: string
}

export const DEFAULT_BRANDING: Branding = { title: 'HowMuchIsTheFish', primaryColor: '#2563eb' }

/** Публичные настройки брендинга (GET /api/settings/public), доступны без входа. */
export function useBranding() {
  const query = useQuery({
    queryKey: ['public-settings'],
    queryFn: () => axios.get<Branding>('/api/settings/public').then((r) => r.data),
    staleTime: 60_000,
    retry: 1,
  })
  const branding = { ...DEFAULT_BRANDING, ...(query.data ?? {}) }
  return { branding, ...query }
}
