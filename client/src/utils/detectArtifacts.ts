// src/utils/detectArtifacts.ts
// Robust ECG artifact detection for filtered ECG streams.
// Targets common artifacts: motion/EMG, baseline wander, flatline/lead-off,
// step/pop, and saturation-like plateaus.
// Designed to be fast enough for offline review and reasonable for moderate data sizes.

export type ArtifactType =
  | "MOTION_EMG"
  | "BASELINE_WANDER"
  | "FLATLINE_LEAD_OFF"
  | "STEP_POP"
  | "SATURATION_PLATEAU";

export type ArtifactItem = {
  id: string;
  type: ArtifactType;
  label: string;
  tSec: number;
  durationSec: number;
  confidence?: number; // 0..1
};

export type DetectArtifactsOptions = {
  windowSec?: number; // analysis window (s)
  strideSec?: number; // step (s)
  mergeGapSec?: number; // merge same-type events separated by small gap
  // If you still have access to raw ADC (0..4095), you can pass adcRange to improve clipping detection.
  adcRange?: { min: number; max: number };
};

type ECGPoint = { t: number; v: number };

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function medianSorted(a: number[]): number {
  const n = a.length;
  if (n === 0) return 0;
  const mid = (n / 2) | 0;
  return n % 2 ? a[mid] : 0.5 * (a[mid - 1] + a[mid]);
}

function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  return medianSorted(s);
}

function mad(a: number[], m?: number): number {
  const med = m ?? median(a);
  const dev = a.map((x) => Math.abs(x - med)).sort((x, y) => x - y);
  const v = medianSorted(dev);
  return v > 1e-12 ? v : 1e-12;
}

// robust std estimate from MAD: sigma ~= 1.4826 * MAD (Gaussian)
function robustSigmaFromMAD(madVal: number): number {
  return 1.4826 * madVal;
}

function makeId(prefix: string, i: number): string {
  return `${prefix}-${i}-${Math.random().toString(16).slice(2)}`;
}

function rms(a: number[]): number {
  if (a.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * a[i];
  return Math.sqrt(s / a.length);
}

function mean(a: number[]): number {
  if (a.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s / a.length;
}

function linearTrendSlope(x: number[], y: number[]): number {
  // slope of y ~ a + b x using least squares; O(n)
  const n = Math.min(x.length, y.length);
  if (n < 2) return 0;

  let sx = 0,
    sy = 0,
    sxx = 0,
    sxy = 0;

  for (let i = 0; i < n; i++) {
    const xi = x[i];
    const yi = y[i];
    sx += xi;
    sy += yi;
    sxx += xi * xi;
    sxy += xi * yi;
  }

  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-12) return 0;
  return (n * sxy - sx * sy) / denom;
}

function labelForType(t: ArtifactType): string {
  switch (t) {
    case "MOTION_EMG":
      return "Motion / Muscle Artifact";
    case "BASELINE_WANDER":
      return "Baseline Wander";
    case "FLATLINE_LEAD_OFF":
      return "Flatline / Lead Off";
    case "STEP_POP":
      return "Step / Pop";
    case "SATURATION_PLATEAU":
      return "Clipping / Saturation";
  }
}

/**
 * Detect artifacts in a filtered ECG trace.
 *
 * Heuristics used (windowed):
 * - Motion/EMG: high derivative energy (RMS of dv) relative to robust global dv scale,
 *              plus high zero-crossing rate of dv (high-frequency content).
 * - Baseline wander: strong linear trend or large low-frequency drift relative to global robust scale.
 * - Flatline/lead-off: extremely low robust variance + low derivative energy.
 * - Step/pop: large median shift between first half and second half of a window.
 * - Saturation/plateau: high fraction of near-constant consecutive samples OR many values near adcRange ends.
 */
export function detectArtifacts(
  ecg: ECGPoint[],
  fsHz: number,
  opts?: DetectArtifactsOptions,
): ArtifactItem[] {
  if (!ecg.length || !Number.isFinite(fsHz) || fsHz <= 0) return [];

  const windowSec = opts?.windowSec ?? 2.0;
  const strideSec = opts?.strideSec ?? 0.25;
  const mergeGapSec = opts?.mergeGapSec ?? 0.4;

  const winN = Math.max(10, Math.round(windowSec * fsHz));
  const stepN = Math.max(1, Math.round(strideSec * fsHz));

  const t = ecg.map((p) => p.t);
  const v = ecg.map((p) => p.v);

  // derivative
  const dv = new Array<number>(v.length).fill(0);
  for (let i = 1; i < v.length; i++) dv[i] = v[i] - v[i - 1];

  // Robust global scales
  const vMed = median(v);
  const vMad = mad(v, vMed);
  const vSigma = robustSigmaFromMAD(vMad);

  const dvMed = median(dv);
  const dvMad = mad(dv, dvMed);
  const dvSigma = robustSigmaFromMAD(dvMad);

  // If the signal is extremely quiet overall, avoid over-triggering.
  const minSigma = 1e-3;
  const safeVSigma = Math.max(vSigma, minSigma);
  const safeDvSigma = Math.max(dvSigma, minSigma);

  type RawEvent = {
    type: ArtifactType;
    startIdx: number;
    endIdx: number;
    confidence: number;
  };

  const rawEvents: RawEvent[] = [];

  // Helper: score and push
  function pushEvent(
    type: ArtifactType,
    startIdx: number,
    endIdx: number,
    conf: number,
  ) {
    rawEvents.push({
      type,
      startIdx,
      endIdx,
      confidence: clamp01(conf),
    });
  }

  for (let start = 0; start + winN < v.length; start += stepN) {
    const end = start + winN;

    const segV = v.slice(start, end);
    const segT = t.slice(start, end);
    const segDv = dv.slice(start + 1, end);

    const segMed = median(segV);
    const segMad = mad(segV, segMed);
    const segSigma = robustSigmaFromMAD(segMad);

    const segDvRms = rms(segDv);
    const segDvMad = mad(segDv, median(segDv));
    const segDvSigma = robustSigmaFromMAD(segDvMad);

    // --- Flatline / lead-off ---
    // Low variability AND low derivative energy.
    const flatVarRatio = segSigma / safeVSigma;
    const flatDvRatio = segDvRms / safeDvSigma;

    if (flatVarRatio < 0.12 && flatDvRatio < 0.8) {
      const conf = clamp01((0.12 - flatVarRatio) / 0.12);
      pushEvent("FLATLINE_LEAD_OFF", start, end, 0.7 + 0.3 * conf);
      continue;
    }

    // --- Saturation / plateau ---
    // Many consecutive near-constant points OR values near ADC limits if provided.
    let plateauCount = 0;
    for (let i = start + 1; i < end; i++) {
      if (Math.abs(v[i] - v[i - 1]) < 1e-6) plateauCount++;
    }
    const plateauFrac = plateauCount / (winN - 1);

    let nearRailFrac = 0;
    if (opts?.adcRange) {
      const { min, max } = opts.adcRange;
      const railEps = (max - min) * 0.01; // 1% of range
      let near = 0;
      for (let i = start; i < end; i++) {
        const vi = v[i];
        if (vi <= min + railEps || vi >= max - railEps) near++;
      }
      nearRailFrac = near / winN;
    }

    if (plateauFrac > 0.35 || nearRailFrac > 0.25) {
      const conf = clamp01(Math.max((plateauFrac - 0.35) / 0.35, nearRailFrac));
      pushEvent("SATURATION_PLATEAU", start, end, 0.6 + 0.4 * conf);
      continue;
    }

    // --- Motion / EMG burst ---
    // High dv energy and high dv zero-crossing rate (high-frequency).
    let zc = 0;
    for (let i = 1; i < segDv.length; i++) {
      if (
        (segDv[i - 1] >= 0 && segDv[i] < 0) ||
        (segDv[i - 1] < 0 && segDv[i] >= 0)
      )
        zc++;
    }
    const zcr = segDv.length > 1 ? zc / (segDv.length - 1) : 0;

    const dvEnergyRatio = segDvRms / safeDvSigma; // robust "how spiky"
    const dvSpreadRatio = segDvSigma / safeDvSigma;

    // thresholds tuned to be robust without triggering on normal QRS
    if (dvEnergyRatio > 5.5 && zcr > 0.18) {
      const conf = clamp01((dvEnergyRatio - 5.5) / 6.0);
      pushEvent("MOTION_EMG", start, end, 0.6 + 0.4 * conf);
      continue;
    }

    // --- Step / pop (electrode pop, reconnect) ---
    // Compare median of first half vs second half: large sudden offset.
    const mid = start + ((winN / 2) | 0);
    const first = v.slice(start, mid);
    const second = v.slice(mid, end);
    const m1 = median(first);
    const m2 = median(second);
    const stepMag = Math.abs(m2 - m1);

    // Use robust scale: step > ~6 sigma tends to be a strong pop
    if (stepMag > 6.0 * safeVSigma) {
      const conf = clamp01((stepMag - 6.0 * safeVSigma) / (10.0 * safeVSigma));
      pushEvent("STEP_POP", start, end, 0.65 + 0.35 * conf);
      continue;
    }

    // --- Baseline wander / drift ---
    // Strong trend slope OR large median offset sustained (but not a step).
    const slope = linearTrendSlope(segT, segV); // units: value/sec
    // Convert slope to expected drift over window:
    const drift = Math.abs(slope) * windowSec;

    // baseline wander if drift is several sigma but not a step event
    if (drift > 4.5 * safeVSigma && stepMag < 3.0 * safeVSigma) {
      const conf = clamp01((drift - 4.5 * safeVSigma) / (8.0 * safeVSigma));
      pushEvent("BASELINE_WANDER", start, end, 0.55 + 0.45 * conf);
      continue;
    }

    // Additional baseline cue: segment median deviates from global median notably
    const medOff = Math.abs(segMed - vMed);
    if (medOff > 4.0 * safeVSigma && stepMag < 3.0 * safeVSigma) {
      const conf = clamp01((medOff - 4.0 * safeVSigma) / (8.0 * safeVSigma));
      pushEvent("BASELINE_WANDER", start, end, 0.5 + 0.5 * conf);
      continue;
    }
  }

  // Merge events: same type close together
  rawEvents.sort((a, b) => a.startIdx - b.startIdx);

  const merged: RawEvent[] = [];
  for (const e of rawEvents) {
    const last = merged[merged.length - 1];
    if (!last) {
      merged.push({ ...e });
      continue;
    }

    const gapSec = t[e.startIdx] - t[last.endIdx] || 0;
    if (last.type === e.type && gapSec <= mergeGapSec) {
      last.endIdx = Math.max(last.endIdx, e.endIdx);
      last.confidence = Math.max(last.confidence, e.confidence);
    } else {
      merged.push({ ...e });
    }
  }

  // Convert to UI items
  const items: ArtifactItem[] = merged.map((e, i) => {
    const tStart = t[e.startIdx] ?? 0;
    const tEnd = t[Math.min(e.endIdx, t.length - 1)] ?? tStart;
    const dur = Math.max(0.1, tEnd - tStart);

    return {
      id: makeId("artifact", i),
      type: e.type,
      label: labelForType(e.type),
      tSec: tStart,
      durationSec: dur,
      confidence: clamp01(e.confidence),
    };
  });

  return items;
}
