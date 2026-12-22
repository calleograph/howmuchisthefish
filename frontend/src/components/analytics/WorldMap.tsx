import { memo, useMemo } from 'react'
import { geoNaturalEarth1, geoPath } from 'd3-geo'
import { feature } from 'topojson-client'
import worldData from 'world-atlas/countries-110m.json'
import type { AnalyticsCity } from '@/lib/analytics-types'

const WIDTH = 800
const HEIGHT = 400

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
    const projection = geoNaturalEarth1().fitSize(
      [WIDTH, HEIGHT],
      countries as never,
    )
    const pathGen = geoPath(projection)
    const countryPaths = countries.features
      .map((f) => pathGen(f as never))
      .filter((d): d is string => !!d)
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

  return (
    <div className={className}>
      <div className="relative overflow-hidden rounded-lg border bg-muted/20">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="block h-auto w-full"
          role="img"
          aria-label="Карта мира с отметками геолокации событий"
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
              const r = Math.min(
                16,
                3 + Math.sqrt(Math.max(1, p.events)) * 1.4 + Math.min(6, p.compromised * 2),
              )
              const color = p.compromised > 0 ? 'var(--destructive)' : 'var(--primary)'
              const label = `${p.city ?? p.country ?? 'Точка'}: событий ${p.events}${
                p.compromised > 0 ? `, ввели данные ${p.compromised}` : ''
              }`
              return (
                <g key={`${p.lat}:${p.lon}:${i}`} transform={`translate(${x}, ${y})`}>
                  {p.compromised > 0 && (
                    <circle r={r + 3} fill={color} opacity={0.18} />
                  )}
                  <circle r={r} fill={color} opacity={0.85} stroke="var(--background)" strokeWidth={1}>
                    <title>{label}</title>
                  </circle>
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
      <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-full bg-primary" aria-hidden="true" />
          события
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-full bg-destructive" aria-hidden="true" />
          ввели данные
        </span>
        <span>размер точки — число событий</span>
      </div>
    </div>
  )
})

export default WorldMap
