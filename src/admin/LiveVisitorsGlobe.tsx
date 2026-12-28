import React, { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import {
  geoOrthographic,
  geoNaturalEarth1,
  geoPath,
  geoGraticule,
  geoDistance,
} from 'd3-geo';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import type { FeatureCollection, Geometry } from 'geojson';
import worldAtlas from 'world-atlas/countries-110m.json';
import { Globe2, Map as MapIcon, Pause, RefreshCw, RotateCw } from 'lucide-react';
import type { VisitorAnalyticsResponse, VisitorLocation } from '../types';
import { Section, Table, Confirm } from './kit';

interface LiveVisitorsGlobeProps {
  data: VisitorAnalyticsResponse | null;
  loading: boolean;
  range: '24h' | '7d' | '30d' | 'all';
  onRangeChange: (range: '24h' | '7d' | '30d' | 'all') => void;
  onRefresh: () => void;
  onClear: () => void;
}

const VIEW_WIDTH = 640;
const VIEW_HEIGHT = 440;
const GLOBE_RADIUS = 186;
const GLOBE_CENTER: [number, number] = [VIEW_WIDTH / 2, VIEW_HEIGHT / 2];

function relativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 45) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function normalizeCountryName(name: string): string {
  return name.toLowerCase().replace(/[^a-z]/g, '');
}

const COUNTRY_NAME_ALIASES: Record<string, string> = {
  unitedstates: 'unitedstatesofamerica',
  usa: 'unitedstatesofamerica',
  uk: 'unitedkingdom',
  moldova: 'moldova',
  republicofmoldova: 'moldova',
  russia: 'russia',
  russianfederation: 'russia',
  southkorea: 'southkorea',
  korearepublicof: 'southkorea',
  czechia: 'czechia',
  czechrepublic: 'czechia',
  uae: 'unitedarabemirates',
  vietnam: 'vietnam',
};

export function LiveVisitorsGlobe({
  data,
  loading,
  range,
  onRangeChange,
  onRefresh,
  onClear,
}: LiveVisitorsGlobeProps) {
  const [viewMode, setViewMode] = useState<'globe' | 'map'>('globe');
  const [rotation, setRotation] = useState<[number, number, number]>([-18, -28, 0]);
  const [autoRotate, setAutoRotate] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [hoveredPoint, setHoveredPoint] = useState<{
    visitor: VisitorLocation;
    x: number;
    y: number;
  } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const draggingRef = useRef<{ startX: number; startY: number; startRot: [number, number, number] } | null>(null);
  const animRef = useRef<number | null>(null);
  const focusedRef = useRef(false);

  const worldFeatures = useMemo(() => {
    const topo = worldAtlas as unknown as Topology<{
      countries: GeometryCollection<{ name?: string }>;
    }>;
    return feature(topo, topo.objects.countries) as FeatureCollection<Geometry, { name?: string }>;
  }, []);

  const graticuleGeo = useMemo(() => geoGraticule().step([20, 20])(), []);

  // Build set of country names with visitors for soft landmass illumination
  const highlightedCountries = useMemo(() => {
    const map = new Map<string, { visitors: number; active: boolean }>();
    for (const c of data?.countries || []) {
      const raw = normalizeCountryName(c.country_name);
      const aliased = COUNTRY_NAME_ALIASES[raw] || raw;
      map.set(raw, { visitors: c.visitors, active: c.active_now > 0 });
      map.set(aliased, { visitors: c.visitors, active: c.active_now > 0 });
    }
    return map;
  }, [data?.countries]);

  // Smooth fly-to animation when selecting a visitor/country
  const focusLocation = useCallback((lng: number, lat: number, visitorId?: string) => {
    setAutoRotate(false);
    focusedRef.current = true;
    if (visitorId) setSelectedId(visitorId);
    if (viewMode !== 'globe') return;

    if (animRef.current) cancelAnimationFrame(animRef.current);
    const targetLng = -lng;
    const targetLat = Math.max(-68, Math.min(68, -lat));

    setRotation((current) => {
      const startLng = current[0];
      const startLat = current[1];
      let deltaLng = ((targetLng - startLng + 540) % 360) - 180;
      const deltaLat = targetLat - startLat;
      const startTime = performance.now();
      const duration = 700;

      const step = (now: number) => {
        const t = Math.min(1, (now - startTime) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        setRotation([startLng + deltaLng * eased, startLat + deltaLat * eased, 0]);
        if (t < 1) {
          animRef.current = requestAnimationFrame(step);
        }
      };
      animRef.current = requestAnimationFrame(step);
      return current;
    });
  }, [viewMode]);

  // Auto-focus first visitor once when real points arrive
  useEffect(() => {
    const pts = data?.mapPoints || [];
    if (pts.length > 0 && !focusedRef.current) {
      const first = pts[0];
      if (first.longitude !== null && first.latitude !== null) {
        focusedRef.current = true;
        setRotation([-first.longitude, Math.max(-60, Math.min(60, -first.latitude)), 0]);
      }
    }
  }, [data?.mapPoints]);

  // Gentle auto-rotate for 3D Earth Globe
  useEffect(() => {
    if (viewMode !== 'globe' || !autoRotate) return;
    let rafId = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(48, now - last);
      last = now;
      if (!draggingRef.current && !hoveredPoint) {
        setRotation((prev) => [(prev[0] + dt * 0.011) % 360, prev[1], 0]);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [viewMode, autoRotate, hoveredPoint]);

  useEffect(() => {
    return () => {
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
  }, []);

  const projection = useMemo(() => {
    if (viewMode === 'map') {
      return geoNaturalEarth1().fitExtent(
        [
          [16, 18],
          [VIEW_WIDTH - 16, VIEW_HEIGHT - 18],
        ],
        worldFeatures,
      );
    }
    return geoOrthographic()
      .scale(GLOBE_RADIUS)
      .translate(GLOBE_CENTER)
      .clipAngle(90)
      .rotate(rotation);
  }, [viewMode, rotation, worldFeatures]);

  const pathGenerator = useMemo(() => geoPath(projection), [projection]);

  const centerLonLat: [number, number] = useMemo(() => [-rotation[0], -rotation[1]], [rotation]);

  const visiblePoints = useMemo(() => {
    const pts = data?.mapPoints || [];
    const out: Array<{ visitor: VisitorLocation; x: number; y: number }> = [];
    for (const v of pts) {
      if (v.latitude === null || v.longitude === null) continue;
      if (viewMode === 'globe') {
        const dist = geoDistance([v.longitude, v.latitude], centerLonLat);
        if (dist > Math.PI / 2 - 0.02) continue;
      }
      const projected = projection([v.longitude, v.latitude]);
      if (!projected) continue;
      out.push({ visitor: v, x: projected[0], y: projected[1] });
    }
    return out;
  }, [data?.mapPoints, viewMode, projection, centerLonLat]);

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (viewMode !== 'globe') return;
    if (animRef.current) cancelAnimationFrame(animRef.current);
    (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId);
    draggingRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startRot: rotation,
    };
    setHoveredPoint(null);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current || viewMode !== 'globe') return;
    const dx = e.clientX - draggingRef.current.startX;
    const dy = e.clientY - draggingRef.current.startY;
    setRotation([
      draggingRef.current.startRot[0] + dx * 0.35,
      Math.max(-72, Math.min(72, draggingRef.current.startRot[1] - dy * 0.35)),
      0,
    ]);
  };

  const handlePointerUp = () => {
    draggingRef.current = null;
  };

  const summary = data?.summary || { activeNow: 0, totalVisitors: 0, totalPageViews: 0, countriesCount: 0 };
  const countries = data?.countries || [];
  const visitors = data?.visitors || [];
  const maxCountryVisitors = Math.max(1, ...countries.map((c) => c.visitors));

  const place = (v: VisitorLocation) => [v.city, v.country_name].filter(Boolean).join(', ') || 'Unknown';
  const stats: Array<[string, number]> = [
    ['Online now', summary.activeNow],
    ['Visitors', summary.totalVisitors],
    ['Page views', summary.totalPageViews],
    ['Countries', summary.countriesCount],
  ];

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div role="group" aria-label="Period" className="flex border border-control rounded-theme overflow-hidden">
          {([['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All time']] as const).map(([r, label]) => (
            <button key={r} type="button" aria-pressed={range === r} onClick={() => onRangeChange(r)} className="px-3.5 min-h-10 text-[0.9375rem] aria-pressed:bg-ink aria-pressed:text-bg">{label}</button>
          ))}
        </div>
        <button type="button" className="btn btn-sm btn-line" onClick={onRefresh} disabled={loading}><RefreshCw size={16} className={loading ? 'spin' : ''} /> Refresh</button>
      </div>

      <dl className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-line border border-line">
        {stats.map(([label, value]) => (
          <div key={label} className="bg-bg p-4 lg:p-5"><dt className="text-sm text-muted">{label}</dt><dd className="mt-1 text-2xl font-semibold">{value}</dd></div>
        ))}
      </dl>

      <div className="mt-8 grid gap-10 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] xl:[&>section]:mt-0">
        <div>
          <div className="relative border border-line select-none">
            <svg
              viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
              className={`w-full h-auto block ${viewMode === 'globe' ? 'cursor-grab active:cursor-grabbing' : ''}`}
              style={{ touchAction: 'pan-y' }}
              role="img"
              aria-label={`World map with ${visiblePoints.length} visitor locations. The table below lists them all.`}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onPointerLeave={() => {
                draggingRef.current = null;
                setHoveredPoint(null);
              }}
            >

              {viewMode === 'globe' && (
                <>
                  <circle
                    cx={GLOBE_CENTER[0]}
                    cy={GLOBE_CENTER[1]}
                    r={GLOBE_RADIUS}
                    fill="var(--surface)"
                    stroke="var(--control)"
                    strokeWidth="1.2"
                  />
                </>
              )}

              {/* Graticule grid */}
              <path
                d={pathGenerator(graticuleGeo) || ''}
                fill="none"
                stroke="var(--border)" opacity="0.6"
                strokeWidth="0.6"
              />

              {/* Countries */}
              <g>
                {worldFeatures.features.map((feat, idx) => {
                  const name = String(feat.properties?.name || '');
                  const info = highlightedCountries.get(normalizeCountryName(name));
                  const fill = info
                    ? info.active
                      ? '#5c5c5a'
                      : '#434342'
                    : '#232323';
                  const stroke = info
                    ? info.active
                      ? '#8a8a87'
                      : '#6a6a68'
                    : '#3a3a3a';
                  return (
                    <path
                      key={feat.id ?? idx}
                      d={pathGenerator(feat) || ''}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth={info ? 0.9 : 0.45}
                    />
                  );
                })}
              </g>

              {/* Visitor Location Points */}
              <g>
                {visiblePoints.map(({ visitor, x, y }) => {
                  const isSelected = selectedId === visitor.id;
                  const pinColor = visitor.is_active ? 'var(--accent)' : 'var(--text)';
                  return (
                    <g
                      key={visitor.id}
                      transform={`translate(${x}, ${y})`}
                      className="cursor-pointer"
                      onPointerEnter={() => setHoveredPoint({ visitor, x, y })}
                      onPointerLeave={() => setHoveredPoint(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (visitor.longitude !== null && visitor.latitude !== null) {
                          focusLocation(visitor.longitude, visitor.latitude, visitor.id);
                        }
                        setHoveredPoint({ visitor, x, y });
                      }}
                    >
                      {visitor.is_active && (
                        <circle
                          r={8}
                          fill="none"
                          stroke={pinColor}
                          strokeWidth="1.6"
                          opacity="0.7"
                        />
                      )}
                      {isSelected && (
                        <circle r={12} fill="none" stroke="#ffffff" strokeWidth="1.2" opacity="0.85" />
                      )}
                      <circle r={isSelected ? 5.5 : 4.2} fill={pinColor} />
                      {/* Larger invisible hit area */}
                      <circle r={14} fill="transparent" />
                    </g>
                  );
                })}
              </g>
            </svg>
            <div className="absolute top-2 right-2 flex">
              <button type="button" className="icon-btn" aria-label={viewMode === 'globe' ? 'Show a flat map' : 'Show the globe'} onClick={() => setViewMode((m) => (m === 'globe' ? 'map' : 'globe'))}>{viewMode === 'globe' ? <MapIcon size={18} /> : <Globe2 size={18} />}</button>
              {viewMode === 'globe' && <button type="button" className="icon-btn" aria-label={autoRotate ? 'Stop turning' : 'Turn the globe'} onClick={() => setAutoRotate((a) => !a)}>{autoRotate ? <Pause size={18} /> : <RotateCw size={18} />}</button>}
            </div>
            {hoveredPoint && (
              <div
                className="pointer-events-none absolute z-20 px-3 py-2 rounded-theme bg-ink text-bg text-sm max-w-[230px]"
                style={{ left: `${Math.min(80, Math.max(20, (hoveredPoint.x / VIEW_WIDTH) * 100))}%`, top: `${Math.max(16, (hoveredPoint.y / VIEW_HEIGHT) * 100 - 4)}%`, transform: 'translate(-50%, -100%)' }}
              >
                <strong className="font-semibold">{place(hoveredPoint.visitor)}</strong><br />
                {hoveredPoint.visitor.page_path}, {hoveredPoint.visitor.is_active ? 'online now' : relativeTime(hoveredPoint.visitor.last_seen_at)}
              </div>
            )}
          </div>
          <p className="mt-2.5 text-sm text-muted flex flex-wrap gap-x-5">
            <span className="inline-flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full bg-accent" />Online in the last 5 minutes</span>
            <span className="inline-flex items-center gap-2"><span className="w-2.5 h-2.5 rounded-full bg-ink" />Earlier</span>
          </p>
        </div>
        <Section title="Countries">
          {countries.length === 0 ? <p className="border-y border-line py-8 text-muted">No visits in this period.</p> : (
            <ul className="border-t border-line max-h-[430px] overflow-y-auto">
              {countries.map((c) => {
                const point = data?.mapPoints.find((p) => p.country_code === c.country_code && p.latitude !== null && p.longitude !== null);
                return (
                  <li key={c.country_code}>
                    <button type="button" disabled={!point} onClick={() => point && focusLocation(point.longitude!, point.latitude!, point.id)} className="w-full text-left py-2.5 pr-2 enabled:hover:text-accent">
                      <span className="flex justify-between gap-4"><span>{c.country_name}</span><span className="num font-medium">{c.visitors}</span></span>
                      <span className="block mt-1.5 h-1.5 bg-raised"><span className="block h-full bg-accent rounded-r-[4px]" style={{ width: `${(c.visitors / maxCountryVisitors) * 100}%` }} /></span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      </div>

      <Section title="Latest visitors" action={visitors.length > 0 ? <Confirm label="Clear log" question="Delete all visitor records?" action="Delete" onConfirm={onClear} /> : undefined}>
        <Table head={['Place', 'Page', 'Device', 'Views', 'Last seen']} count={visitors.length} empty="Nobody visited in this period.">
          {visitors.map((v) => (
            <tr key={v.id}><td>{place(v)}</td><td className="break-all">{v.page_path}</td><td className="capitalize">{v.device_type}</td><td className="num">{v.visit_count}</td><td className="num whitespace-nowrap">{v.is_active ? 'Online now' : relativeTime(v.last_seen_at)}</td></tr>
          ))}
        </Table>
      </Section>
    </div>
  );
}
