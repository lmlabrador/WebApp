import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ReferenceArea,
  CartesianGrid,
} from "recharts";

type ECGPoint = { t: number; v: number };

type Props = {
  title?: string;
  subtitle?: string;
  data?: ECGPoint[];
  yLabel?: string;

  jumpTo?: number | null; // seconds
  highlightWindowSec?: number;
};

function makeDemoECG(n = 250 * 180): ECGPoint[] {
  const fs = 250;
  const out: ECGPoint[] = [];

  for (let i = 0; i < n; i++) {
    const t = i / fs;
    const phase = t % 1.0;

    let v = 0;

    if (phase > 0.15 && phase < 0.22) {
      v += 0.12 * Math.sin(((phase - 0.15) / 0.07) * Math.PI);
    }
    if (phase > 0.38 && phase < 0.42) v -= 0.15;
    if (phase > 0.42 && phase < 0.44) v += 1.2;
    if (phase > 0.44 && phase < 0.48) v -= 0.35;
    if (phase > 0.6 && phase < 0.75) {
      v += 0.25 * Math.sin(((phase - 0.6) / 0.15) * Math.PI);
    }

    v += 0.05 * Math.sin(2 * Math.PI * 0.33 * t);
    v += 0.01 * Math.sin(2 * Math.PI * 22 * t);

    const adc = Math.round(2048 + v * 1200);
    out.push({ t, v: Math.max(0, Math.min(4095, adc)) });
  }

  return out;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

function clampDomain(
  [l, r]: [number, number],
  [b0, b1]: [number, number],
): [number, number] {
  const span = Math.max(1e-9, r - l);
  if (span >= b1 - b0) return [b0, b1];

  const maxLeft = b1 - span;
  const left = clamp(l, b0, maxLeft);
  return [left, left + span];
}

function buildTicks(domain: [number, number], step = 0.5, maxTicks = 200) {
  const [l, r] = domain;
  const span = r - l;
  if (!Number.isFinite(span) || span <= 0) return [];

  const est = Math.floor(span / step) + 1;
  const effectiveStep = est > maxTicks ? span / maxTicks : step;

  const start = Math.ceil(l / effectiveStep) * effectiveStep;
  const ticks: number[] = [];
  for (let x = start; x <= r + 1e-9; x += effectiveStep) {
    ticks.push(Number(x.toFixed(6)));
    if (ticks.length > maxTicks + 5) break;
  }
  return ticks;
}

function EcgChart({
  data,
  xDomain,
  yLabel,
  highlight,
}: {
  data: ECGPoint[];
  xDomain: [number, number];
  yLabel: string;
  highlight: { left: number; right: number } | null;
}) {
  const ticks = useMemo(() => buildTicks(xDomain, 0.5), [xDomain]);

  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart
        data={data}
        margin={{ top: 10, right: 18, bottom: 10, left: 10 }}
      >
        <CartesianGrid strokeDasharray="3 3" />

        <XAxis
          dataKey="t"
          type="number"
          domain={xDomain}
          allowDataOverflow
          ticks={ticks}
          tick={{ fontSize: 12 }}
          tickFormatter={(v: number) => `${v.toFixed(1)}s`}
          minTickGap={18}
          axisLine={false}
          tickLine={false}
        />

        <YAxis
          domain={[0, 4095]}
          tick={{ fontSize: 12 }}
          tickFormatter={(v: number) => v.toFixed(0)}
          axisLine={false}
          tickLine={false}
          width={55}
          label={{ value: yLabel, angle: -90, position: "insideLeft" }}
        />

        <Tooltip
          cursor={{ stroke: "rgba(0,0,0,0.15)", strokeWidth: 1 }}
          isAnimationActive={false}
          formatter={(value) => {
            const num = typeof value === "number" ? value : Number(value);
            if (!Number.isFinite(num)) return ["—", yLabel];
            return [num.toFixed(0), yLabel];
          }}
          labelFormatter={(label) => {
            const num = typeof label === "number" ? label : Number(label);
            if (!Number.isFinite(num)) return "t=—";
            return `t=${num.toFixed(3)}s`;
          }}
        />

        {highlight && (
          <ReferenceArea
            x1={highlight.left}
            x2={highlight.right}
            strokeOpacity={0}
            fillOpacity={0.12}
            fill="var(--cornell-red)"
          />
        )}

        <Line
          type="monotone"
          dataKey="v"
          dot={false}
          strokeWidth={2}
          stroke="var(--cornell-red)"
          isAnimationActive={false}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}

export default function ECGWaveformPanel({
  title = "ECG Waveform - Channel 1",
  subtitle = "Demo data (will be replaced by uploaded file)",
  data,
  yLabel = "ADC (0-4095)",
  jumpTo = null,
  highlightWindowSec = 8,
}: Props) {
  const chartData = useMemo(() => data ?? makeDemoECG(), [data]);

  const baseDomain = useMemo<[number, number]>(() => {
    if (chartData.length < 2) return [0, 60];
    return [chartData[0].t, chartData[chartData.length - 1].t];
  }, [chartData]);

  // -------------------------
  // Single source of truth
  // -------------------------
  const [intervalSec, setIntervalSec] = useState<number>(60); // default 60s
  const [xDomain, setXDomain] = useState<[number, number]>(() => {
    const left = baseDomain[0];
    const right = Math.min(left + 60, baseDomain[1]);
    return [left, right];
  });

  const [activityHighlight, setActivityHighlight] = useState<{
    left: number;
    right: number;
  } | null>(null);

  // Separate zoom panel domain (below main plot)
  const [zoomViewDomain, setZoomViewDomain] = useState<[number, number] | null>(
    null,
  );

  // -------------------------
  // Horizontal scrolling (restored)
  // -------------------------
  const scrollRef = useRef<HTMLDivElement>(null);
  const programmaticScrollRef = useRef(false);

  // pixels per second (scroll speed / density)
  const pixelsPerSecond = 120;

  const totalSeconds = Math.max(0, baseDomain[1] - baseDomain[0]);
  const contentWidthPx = Math.max(1, totalSeconds * pixelsPerSecond);

  const syncScrollToDomain = (domain: [number, number]) => {
    const el = scrollRef.current;
    if (!el) return;
    const leftSec = domain[0] - baseDomain[0];
    const leftPx = leftSec * pixelsPerSecond;

    programmaticScrollRef.current = true;
    el.scrollLeft = leftPx;
    // release flag next frame so onScroll doesn’t fight us
    requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  };

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (programmaticScrollRef.current) return;

    const leftSec = el.scrollLeft / pixelsPerSecond + baseDomain[0];
    const next: [number, number] = [leftSec, leftSec + intervalSec];
    const clamped = clampDomain(next, baseDomain);

    setXDomain(clamped);
    // keep intervalSec unchanged; scroll is panning
    setActivityHighlight(null);
  };

  // Ensure xDomain remains valid as data changes
  useEffect(() => {
    setXDomain((prev) => clampDomain(prev, baseDomain));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseDomain[0], baseDomain[1]]);

  // Initial setup (force 60s + scroll to start)
  useEffect(() => {
    if (chartData.length < 2) return;
    setIntervalSec(60);
    const left = baseDomain[0];
    const right = Math.min(left + 60, baseDomain[1]);
    const dom: [number, number] = [left, right];
    setXDomain(dom);
    setActivityHighlight(null);
    setZoomViewDomain(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartData.length]);

  // Whenever xDomain changes (buttons/drag/jump), sync scroll position
  useEffect(() => {
    syncScrollToDomain(xDomain);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [xDomain[0], xDomain[1]]);

  const resetZoom = () => {
    setIntervalSec(60);
    const left = baseDomain[0];
    const right = Math.min(left + 60, baseDomain[1]);
    const dom: [number, number] = [left, right];
    setXDomain(dom);
    setActivityHighlight(null);
    setZoomViewDomain(null);
  };

  const setInterval = (sec: number) => {
    setIntervalSec(sec);
    setXDomain((prev) => clampDomain([prev[0], prev[0] + sec], baseDomain));
    setActivityHighlight(null);
  };

  // -------------------------
  // Activity jump FIX
  // -------------------------
  useEffect(() => {
    if (jumpTo == null) return;
    if (chartData.length < 2) return;

    const jt = clamp(jumpTo, baseDomain[0], baseDomain[1]);

    // Pan so jt is visible (place it ~20% inside the window)
    const span = intervalSec;
    const pad = Math.min(span * 0.2, 5);
    const desiredLeft = jt - pad;

    const view = clampDomain([desiredLeft, desiredLeft + span], baseDomain);
    setXDomain(view);

    const hlLeft = clamp(jt, baseDomain[0], baseDomain[1]);
    const hlRight = clamp(
      jt + Math.max(0.1, highlightWindowSec),
      baseDomain[0],
      baseDomain[1],
    );
    setActivityHighlight({ left: hlLeft, right: hlRight });
  }, [jumpTo, highlightWindowSec, baseDomain, chartData.length, intervalSec]);

  // -------------------------
  // Drag-zoom overlay (viewport-based)
  // -------------------------
  const overlayRef = useRef<HTMLDivElement>(null);

  const [isDragging, setIsDragging] = useState(false);
  const dragStartPxRef = useRef<number | null>(null);
  const lastPxRef = useRef<number | null>(null);

  // Freeze domain at drag start
  const dragStartDomainRef = useRef<[number, number] | null>(null);

  const [rubberBand, setRubberBand] = useState<{
    leftPx: number;
    widthPx: number;
    cursorPx: number | null;
  }>({ leftPx: 0, widthPx: 0, cursorPx: null });

  const getLocalX = (clientX: number) => {
    const el = overlayRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return clamp(clientX - r.left, 0, r.width);
  };

  const pxToTimeFrozen = (px: number) => {
    const el = overlayRef.current;
    const frozen = dragStartDomainRef.current ?? xDomain;
    if (!el) return frozen[0];

    const w = el.clientWidth || 1;
    const [leftT, rightT] = frozen;
    const span = rightT - leftT || 1e-9;
    return leftT + (px / w) * span;
  };

  const clearDrag = () => {
    setIsDragging(false);
    dragStartPxRef.current = null;
    lastPxRef.current = null;
    dragStartDomainRef.current = null;
    setRubberBand({ leftPx: 0, widthPx: 0, cursorPx: null });
  };

  const applyZoomFromPx = (startPx: number, curPx: number) => {
    const w = overlayRef.current?.clientWidth ?? 0;
    if (w <= 0) return;

    const aPx = clamp(Math.min(startPx, curPx), 0, w);
    const bPx = clamp(Math.max(startPx, curPx), 0, w);

    setRubberBand((s) => ({
      ...s,
      leftPx: aPx,
      widthPx: Math.max(1, bPx - aPx), // ensure visible width
    }));

    const t1 = pxToTimeFrozen(aPx);
    const t2 = pxToTimeFrozen(bPx);

    let left = clamp(Math.min(t1, t2), baseDomain[0], baseDomain[1]);
    let right = clamp(Math.max(t1, t2), baseDomain[0], baseDomain[1]);

    if (right - left < 0.02) return;

    const next = clampDomain([left, right], baseDomain);

    // Live zoom
    setXDomain(next);
    setIntervalSec(next[1] - next[0]);
    setActivityHighlight(null);
  };

  const onPointerDownCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;

    const x = getLocalX(e.clientX);

    setIsDragging(true);
    dragStartPxRef.current = x;
    lastPxRef.current = x;
    dragStartDomainRef.current = xDomain; // freeze domain here

    setRubberBand({ leftPx: x, widthPx: 1, cursorPx: x }); // show highlight immediately
    setActivityHighlight(null);

    // capture pointer on overlay
    overlayRef.current?.setPointerCapture?.(e.pointerId);
  };

  const onOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const x = getLocalX(e.clientX);
    setRubberBand((s) => ({ ...s, cursorPx: x }));

    if (!isDragging) return;

    const startPx = dragStartPxRef.current;
    if (startPx == null) return;

    lastPxRef.current = x;
    applyZoomFromPx(startPx, x);
  };

  const onOverlayPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;

    const startPx = dragStartPxRef.current;
    const endPx = lastPxRef.current ?? getLocalX(e.clientX);

    if (startPx != null) applyZoomFromPx(startPx, endPx);

    // Create the separate zoom view BELOW using the final selected domain
    setZoomViewDomain((_) => xDomain);

    clearDrag();
  };

  const onOverlayLostCapture = () => {
    if (isDragging) clearDrag();
  };

  const onOverlayPointerLeave = () => {
    setRubberBand((s) => ({ ...s, cursorPx: null }));
  };

  useEffect(() => {
    const onWinUp = () => {
      if (isDragging) clearDrag();
    };
    window.addEventListener("pointerup", onWinUp);
    return () => window.removeEventListener("pointerup", onWinUp);
  }, [isDragging]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && isDragging) clearDrag();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isDragging]);

  return (
    <div className="frosted-glass rounded-2xl p-6 shadow-lg">
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h3
            className="text-md font-medium"
            style={{ color: "var(--eerie-black)" }}
          >
            {title}
          </h3>
          <p className="text-sm" style={{ color: "var(--silver)" }}>
            {subtitle}
          </p>
        </div>

        <button
          type="button"
          onClick={resetZoom}
          className="frosted-glass glow-hover rounded-xl px-4 py-2 text-sm transition-all duration-300"
          style={{ color: "var(--cornell-red)" }}
        >
          Reset
        </button>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {[1, 5, 10, 30, 60].map((sec) => (
          <button
            key={sec}
            type="button"
            onClick={() => setInterval(sec)}
            className="px-3 py-1.5 rounded-lg text-sm font-medium transition-all"
            style={{
              background:
                Math.abs(intervalSec - sec) < 1e-6
                  ? "rgba(178, 34, 34, 0.15)"
                  : "rgba(255, 255, 255, 0.08)",
              border:
                Math.abs(intervalSec - sec) < 1e-6
                  ? "1px solid rgba(178, 34, 34, 0.4)"
                  : "1px solid rgba(255, 255, 255, 0.15)",
              backdropFilter: "blur(10px)",
              color:
                Math.abs(intervalSec - sec) < 1e-6
                  ? "var(--cornell-red)"
                  : "var(--silver)",
            }}
          >
            {sec}s
          </button>
        ))}
      </div>

      {/* MAIN PLOT (with horizontal scroll restored) */}
      <div
        className="ecg-paper-bg rounded-xl p-4"
        style={{ width: "100%", height: 420, position: "relative" }}
      >
        {/* Scrollable viewport */}
        <div
          ref={scrollRef}
          onScroll={onScroll}
          style={{
            width: "100%",
            height: "100%",
            overflowX: "auto",
            overflowY: "hidden",
            position: "relative",
          }}
        >
          {/* Wide content for scrolling */}
          <div
            style={{
              width: `${contentWidthPx}px`,
              height: "100%",
              position: "relative",
            }}
          >
            {/* Chart occupies the whole wide content */}
            <div style={{ width: "100%", height: "100%" }}>
              <EcgChart
                data={chartData}
                xDomain={xDomain}
                yLabel={yLabel}
                highlight={activityHighlight}
              />
            </div>
          </div>
        </div>

        {/* Viewport overlay (pixel-accurate zoom selection) */}
        <div
          ref={overlayRef}
          onPointerDownCapture={onPointerDownCapture}
          onPointerMove={onOverlayPointerMove}
          onPointerUp={onOverlayPointerUp}
          onPointerLeave={onOverlayPointerLeave}
          onLostPointerCapture={onOverlayLostCapture}
          style={{
            position: "absolute",
            inset: 16, // match p-4 padding (16px) so overlay aligns with plot
            zIndex: 50,
            cursor: isDragging ? "grabbing" : "crosshair",
            // critical: don’t block hover unless dragging
            pointerEvents: isDragging ? "auto" : "none",
          }}
        >
          {/* Crosshair during drag */}
          {isDragging && rubberBand.cursorPx != null && (
            <div
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: rubberBand.cursorPx,
                width: 1,
                background: "rgba(0,0,0,0.18)",
                transform: "translateX(-0.5px)",
                zIndex: 60,
              }}
            />
          )}

          {/* Rubber-band highlight (VISIBLE DURING DRAG) */}
          {isDragging && rubberBand.widthPx > 0 && (
            <div
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: rubberBand.leftPx,
                width: rubberBand.widthPx,
                background: "rgba(0,0,0,0.08)",
                outline: "1px solid rgba(0,0,0,0.18)",
                zIndex: 70,
              }}
            />
          )}
        </div>

        {/* When idle, we still need a way to start drag without blocking tooltip.
            So we place a "pointerdown-only" capture layer that does NOT block hover events:
            pointerEvents:auto is needed for pointerdown, but we keep it ONLY for down by putting it behind the chart tooltip logic.
            To avoid blocking hover, we keep this layer at low zIndex so SVG still receives hover. */}
        <div
          onPointerDownCapture={onPointerDownCapture}
          style={{
            position: "absolute",
            inset: 16,
            zIndex: 6, // below overlay and below most chart interaction, but still receives capture
            background: "transparent",
          }}
        />
      </div>

      {/* ZOOM VIEW (separate panel below) */}
      {zoomViewDomain && (
        <div
          className="mt-4 ecg-paper-bg rounded-xl p-4"
          style={{ width: "100%", height: 320, position: "relative" }}
        >
          <div className="mb-3 flex items-center justify-between">
            <div>
              <div
                className="text-sm font-medium"
                style={{ color: "var(--eerie-black)" }}
              >
                Zoom View
              </div>
              <div className="text-xs" style={{ color: "var(--silver)" }}>
                {zoomViewDomain[0].toFixed(3)}s → {zoomViewDomain[1].toFixed(3)}
                s
              </div>
            </div>

            <button
              type="button"
              onClick={() => setZoomViewDomain(null)}
              className="frosted-glass glow-hover rounded-xl px-3 py-1.5 text-sm transition-all duration-300"
              style={{ color: "var(--cornell-red)" }}
            >
              Close
            </button>
          </div>

          <div style={{ width: "100%", height: "calc(100% - 40px)" }}>
            <EcgChart
              data={chartData}
              xDomain={zoomViewDomain}
              yLabel={yLabel}
              highlight={null}
            />
          </div>
        </div>
      )}

      <p className="mt-3 text-xs" style={{ color: "var(--silver)" }}>
        Scroll horizontally to pan. Drag to rubber-band zoom (highlight shows
        during drag). Tooltip works when not dragging. X ticks are at 0.5s. Y
        stays fixed at 0–4095. Activity jump pans + highlights.
      </p>
    </div>
  );
}
