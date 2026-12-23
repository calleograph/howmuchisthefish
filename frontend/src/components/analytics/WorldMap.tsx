import { memo, useMemo } from 'react'
import { geoNaturalEarth1, geoPath } from 'd3-geo'
import { feature } from 'topojson-client'
import worldData from 'world-atlas/countries-110m.json'
import type { AnalyticsCity } from '@/lib/analytics-types'

const WIDTH = 800
const HEIGHT = 400
const PAD = 10
const EVENTS_COLOR = '#2563eb'
const COMPROMISED_COLOR = '#dc2626'

function pluralRu(n: number, forms: [string, string, string]) {
  const abs = Math.abs(n)
  const mod100 = abs % 100
  const mod10 = abs % 10
  if (mod100 > 10 && mod100 < 20) return forms[2]
  if (mod10 > 1 && mod10 < 5) return forms[1]
  if (mod10 === 1) return forms[0]
  return forms[2]
}

// world-atlas — статический TopoJSON (Natural Earth, public domain), без
// сетевых запросов и внешних карт-API (ADR-0013).
const countries = (feature as unknown as (topo: unknown, obj: unknown) => unknown)(
  worldData,
  (worldData as unknown as { objects: { countries: unknown } }).objects.countries,
) as { type: 'FeatureCollection'; features: unknown[] }

export const WorldMap = memo(function WorldMap({
  points,
  className,
}: {
  points: AnalyticsCity[]
  className?: string
}) {
  const { paths, project } = useMemo(() => {
    const projection = geoNaturalEarth1().fitExtent(
      [
        [PAD, PAD],
        [WIDTH - PAD, HEIGHT - PAD],
      ],
      countries as never,
    )
    const pathGen = geoPath(projection)
    const countryPaths = countries.features.map((f) => pathGen(f as never)).filter((d): d is string => !!d)
    return {
      paths: countryPaths,
      project: (lon: number, lat: number) => projection([lon, lat]),
    }
  }, [])

  const located = useMemo(
    () =>
      points.filter(
        (p) => p.lat !== null && p.lon !== null && Number.isFinite(p.lat) && Number.isFinite(p.lon),
      ),
    [points],
  )

  const maxEvents = useMemo(() => Math.max(1, ...located.map((p) => Math.max(0, p.events))), [located])

  return (
    <div className={className}>
      <div className="relative overflow-hidden rounded-lg border bg-muted/20">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="block h-auto w-full"
          role="img"
          aria-label="Карта мира: синие кольца — события по числу событий, красные точки — ввод данных"
        >
          <g>
            {paths.map((d, i) => (
              <path
                key={i}
                d={d}
                fill="var(--muted)"
                stroke="var(--border)"
                strokeWidth={0.5}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </g>
          <g>
            {located.map((p, i) => {
              const xy = project(p.lon as number, p.lat as number)
              if (!xy) return null
              const [x, y] = xy
              const r = 4 + Math.sqrt(Math.max(0, p.events) / maxEvents) * 8
              const innerR = Math.min(4.5, Math.max(2.5, r * 0.45))
              const place = [p.city, p.country].filter(Boolean).join(', ') || p.country || 'Точка'
              const label = `${place}: ${p.events} ${pluralRu(p.events, [
                'событие',
                'события',
                'событий',
              ])} · ввели данные: ${p.compromised}`
              return (
                <g key={`${p.lat}:${p.lon}:${i}`} transform={`translate(${x}, ${y})`}>
                  <circle
                    r={r}
                    fill={EVENTS_COLOR}
                    fillOpacity={0.2}
                    stroke={EVENTS_COLOR}
                    strokeWidth={1.2}
                    vectorEffect="non-scaling-stroke"
                  />
                  {p.compromised > 0 && (
                    <circle
                      r={innerR}
                      fill={COMPROMISED_COLOR}
                      stroke="#ffffff"
                      strokeWidth={1}
                      vectorEffect="non-scaling-stroke"
                    />
                  )}
                  <title>{label}</title>
                </g>
              )
            })}
          </g>
        </svg>
        {located.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
            <p className="rounded-full border bg-background/90 px-4 py-1.5 text-center text-xs text-muted-foreground shadow-sm backdrop-blur-sm">
              Геоточки появятся после событий с публичных IP-адресов
            </p>
          </div>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <svg width={14} height={14} viewBox="0 0 14 14" aria-hidden="true">
            <circle
              cx={7}
              cy={7}
              r={5.5}
              fill={EVENTS_COLOR}
              fillOpacity={0.2}
              stroke={EVENTS_COLOR}
              strokeWidth={1.2}
            />
          </svg>
          события
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width={14} height={14} viewBox="0 0 14 14" aria-hidden="true">
            <circle
              cx={7}
              cy={7}
              r={5.5}
              fill={EVENTS_COLOR}
              fillOpacity={0.2}
              stroke={EVENTS_COLOR}
              strokeWidth={1.2}
            />
            <circle cx={7} cy={7} r={2.5} fill={COMPROMISED_COLOR} stroke="#ffffff" strokeWidth={1} />
          </svg>
          ввели данные
        </span>
        <span>размер кольца — число событий</span>
      </div>
    </div>
  )
})

export default WorldMap
