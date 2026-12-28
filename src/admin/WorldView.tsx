import { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { geoDistance, geoGraticule10, geoNaturalEarth1, geoOrthographic, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import type { FeatureCollection, Geometry } from 'geojson';
import atlas from 'world-atlas/countries-110m.json';
import { Globe2, Map as MapIcon, Minus, Pause, Play, Plus } from 'lucide-react';
import { COUNTRIES } from '../lib/countries';
import type { VisitorCountryStat, VisitorPlace } from '../types';
import { ago, placeName } from './kit';

const topo = atlas as unknown as Topology<{ countries: GeometryCollection<{ name?: string }> }>;
const WORLD = feature(topo, topo.objects.countries) as FeatureCollection<Geometry, { name?: string }>;
const GRID = geoGraticule10();
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
/** The full turn that is shortest from a to b. */
const turn = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

export interface WorldHandle { flyTo: (longitude: number, latitude: number, id?: string) => void }

/**
 * The world is drawn on a canvas and only when something moved. The pins are real buttons on top,
 * so they pulse in CSS, take a click or the Tab key, and never make React render while the globe turns.
 */
export function WorldView({ places, countries, handle }: { places: VisitorPlace[]; countries: VisitorCountryStat[]; handle: React.Ref<WorldHandle> }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pins = useRef(new Map<string, HTMLButtonElement>());
  const [flat, setFlat] = useState(false);
  const [spinning, setSpinning] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [open, setOpen] = useState<string | null>(null);
  // What the drawing loop reads. Changing it asks for one new frame instead of a React render.
  const view = useRef({ lng: 18, lat: 28, zoom: 1, width: 0, height: 0, dirty: true, held: false, over: false, placed: false, fly: null as null | { from: [number, number]; by: [number, number]; at: number } });
  const live = useRef({ spinning, flat, places, open });
  live.current = { spinning, flat, places, open };

  const share = useMemo(() => {
    const max = Math.max(1, ...countries.map((c) => c.visitors));
    return new Map(countries.filter((c) => COUNTRIES[c.country_code]).map((c) => [COUNTRIES[c.country_code][0], Math.sqrt(c.visitors / max)]));
  }, [countries]);

  useImperativeHandle(handle, () => ({
    flyTo(longitude, latitude, id) {
      const v = view.current;
      setSpinning(false);
      setOpen(id || null);
      const to: [number, number] = [longitude, clamp(latitude, -62, 62)];
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) [v.lng, v.lat] = to;
      else v.fly = { from: [v.lng, v.lat], by: [turn(v.lng, to[0]), to[1] - v.lat], at: performance.now() };
      v.dirty = true;
    },
  }));

  // Opens on the newest visitor instead of an empty ocean. Only once, so a refresh never moves the globe.
  useEffect(() => {
    const v = view.current;
    if (!v.placed && places[0]) {
      v.placed = true;
      v.lng = places[0].longitude;
      v.lat = clamp(places[0].latitude, -45, 45);
    }
    v.dirty = true;
  }, [places, share, flat, open]);

  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext('2d')!;
    const v = view.current;
    const css = getComputedStyle(box.current!);
    const color = (name: string) => css.getPropertyValue(name).trim();
    const accent = color('--accent');
    const ink = color('--text');
    const size = new ResizeObserver(([e]) => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      v.width = e.contentRect.width;
      v.height = e.contentRect.height;
      el.width = Math.round(v.width * dpr);
      el.height = Math.round(v.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      v.dirty = true;
    });
    size.observe(box.current!);
    let onScreen = true;
    const seen = new IntersectionObserver(([e]) => (onScreen = e.isIntersecting));
    seen.observe(box.current!);

    const draw = () => {
      const { width: w, height: h } = v;
      const { flat: isFlat, places: spots, open: selected } = live.current;
      if (!w) return;
      const pad = 18;
      const radius = (Math.min(w, h) / 2 - pad) * v.zoom;
      const projection = isFlat
        ? geoNaturalEarth1().fitExtent([[pad, pad], [w - pad, h - pad]], { type: 'Sphere' })
        : geoOrthographic().scale(radius).translate([w / 2, h / 2]).clipAngle(90).rotate([-v.lng, -v.lat]);
      const path = geoPath(projection, ctx);
      ctx.clearRect(0, 0, w, h);

      ctx.beginPath();
      path({ type: 'Sphere' });
      if (isFlat) ctx.fillStyle = accent;
      else {
        const light = ctx.createRadialGradient(w / 2 - radius * 0.4, h / 2 - radius * 0.5, radius * 0.1, w / 2, h / 2, radius);
        light.addColorStop(0, accent);
        light.addColorStop(1, 'transparent');
        ctx.fillStyle = light;
      }
      ctx.globalAlpha = isFlat ? 0.05 : 0.26;
      ctx.fill();

      ctx.globalAlpha = 0.09;
      ctx.lineWidth = 0.7;
      ctx.strokeStyle = ink;
      ctx.beginPath();
      path(GRID);
      ctx.stroke();

      for (const f of WORLD.features) {
        const amount = f.id === undefined ? undefined : share.get(Number(f.id));
        ctx.beginPath();
        path(f);
        ctx.fillStyle = amount ? accent : ink;
        ctx.globalAlpha = amount ? 0.28 + amount * 0.42 : 0.15;
        ctx.fill();
        ctx.strokeStyle = amount ? accent : ink;
        ctx.globalAlpha = amount ? 0.9 : 0.2;
        ctx.lineWidth = amount ? 0.9 : 0.5;
        ctx.stroke();
      }
      ctx.beginPath();
      path({ type: 'Sphere' });
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.globalAlpha = 1;

      for (const s of spots) {
        const pin = pins.current.get(s.id);
        if (!pin) continue;
        const point = projection([s.longitude, s.latitude]);
        const front = Boolean(point) && (isFlat || geoDistance([s.longitude, s.latitude], [v.lng, v.lat]) < Math.PI / 2 - 0.05) && point![0] > 0 && point![0] < w && point![1] > 0 && point![1] < h;
        pin.style.visibility = front ? 'visible' : 'hidden';
        if (!front) continue;
        pin.style.transform = `translate(${point![0]}px, ${point![1]}px)`;
        pin.dataset.side = point![0] > w * 0.62 ? 'left' : point![0] < w * 0.38 ? 'right' : 'middle';
        pin.style.zIndex = s.id === selected ? '3' : s.active_now ? '2' : '1';
      }
    };

    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(48, now - last);
      last = now;
      if (!onScreen || document.hidden) return;
      if (v.fly) {
        const t = clamp((now - v.fly.at) / 900, 0, 1);
        const eased = 1 - (1 - t) ** 4;
        v.lng = v.fly.from[0] + v.fly.by[0] * eased;
        v.lat = v.fly.from[1] + v.fly.by[1] * eased;
        if (t === 1) v.fly = null;
        v.dirty = true;
      } else if (live.current.spinning && !live.current.flat && !v.held && !v.over && !live.current.open) {
        v.lng = (v.lng + dt * 0.006) % 360;
        v.dirty = true;
      }
      if (!v.dirty) return;
      v.dirty = false;
      draw();
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); size.disconnect(); seen.disconnect(); };
  }, [share]);

  const drag = useRef<{ x: number; y: number; lng: number; lat: number } | null>(null);
  const move = (dLng: number, dLat: number) => {
    const v = view.current;
    v.fly = null;
    v.lng += dLng;
    v.lat = clamp(v.lat + dLat, -72, 72);
    v.dirty = true;
  };
  const zoom = (by: number) => {
    view.current.zoom = clamp(view.current.zoom * by, 1, 4);
    view.current.dirty = true;
  };
  const release = () => { drag.current = null; view.current.held = false; };

  return (
    <div ref={box} onPointerEnter={(e) => { view.current.over = e.pointerType === 'mouse'; }} onPointerLeave={() => { view.current.over = false; }} className="relative overflow-hidden select-none flex-1 min-h-[min(118vw,440px)] lg:min-h-[520px]">
      <canvas
        ref={canvas} tabIndex={flat ? -1 : 0} role="img" style={{ touchAction: 'pan-y' }}
        aria-label={`World map with visitors in ${places.length} ${places.length === 1 ? 'place' : 'places'}. ${flat ? '' : 'Drag it or use the arrow keys to turn the globe. '}The lists next to and below it hold the same information.`}
        className={`absolute inset-0 w-full h-full rounded-theme ${flat ? '' : 'cursor-grab active:cursor-grabbing'}`}
        onPointerDown={(e) => {
          setOpen(null);
          if (flat) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, lng: view.current.lng, lat: view.current.lat };
          view.current.held = true;
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const v = view.current;
          const degrees = 57 / ((Math.min(v.width, v.height) / 2) * v.zoom);
          move(d.lng - (e.clientX - d.x) * degrees - v.lng, clamp(d.lat + (e.clientY - d.y) * degrees, -72, 72) - v.lat);
        }}
        onPointerUp={release} onPointerCancel={release}
        onKeyDown={(e) => {
          const step = ({ ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, 8], ArrowDown: [0, -8] } as Record<string, [number, number]>)[e.key];
          if (!step || flat) return;
          e.preventDefault();
          setSpinning(false);
          move(...step);
        }}
      />
      {places.map((p) => (
        <button
          key={p.id} type="button" className="pin" data-live={p.active_now > 0 || undefined} data-open={open === p.id || undefined}
          style={{ visibility: 'hidden' }}
          ref={(el) => { if (el) pins.current.set(p.id, el); else pins.current.delete(p.id); }}
          aria-label={`${placeName(p)}, ${p.visitors} ${p.visitors === 1 ? 'visitor' : 'visitors'}${p.active_now ? `, ${p.active_now} online now` : ''}`}
          onClick={() => setOpen(open === p.id ? null : p.id)}
        >
          <span className="pin-label">
            <strong className="font-semibold">{placeName(p)}</strong>
            <span className="block text-muted">{p.active_now ? `${p.active_now} online now` : `Last visit ${ago(p.last_seen_at)}`}{p.visitors > 1 ? `, ${p.visitors} in total` : ''}</span>
            {p.approximate && <span className="block text-muted">Only the country is known</span>}
          </span>
        </button>
      ))}
      <div className="absolute z-10 top-3 right-3 flex flex-col rounded-theme border border-line bg-bg/85 overflow-hidden">
        <button type="button" className="icon-btn" aria-label={flat ? 'Show the globe' : 'Show a flat map'} onClick={() => { setOpen(null); setFlat(!flat); }}>{flat ? <Globe2 size={18} /> : <MapIcon size={18} />}</button>
        {!flat && (
          <>
            <button type="button" className="icon-btn" aria-label={spinning ? 'Stop turning' : 'Turn the globe'} onClick={() => { setOpen(null); setSpinning(!spinning); }}>{spinning ? <Pause size={18} /> : <Play size={18} />}</button>
            <button type="button" className="icon-btn" aria-label="Zoom in" onClick={() => zoom(1.4)}><Plus size={18} /></button>
            <button type="button" className="icon-btn" aria-label="Zoom out" onClick={() => zoom(1 / 1.4)}><Minus size={18} /></button>
          </>
        )}
      </div>
    </div>
  );
}
