// Digital filtering utilities for ECG data
// Implements: median filter, biquad IIR filters (lowpass/highpass/notch),
// zero-phase forward-backward filtering, and a cascade:
// Median -> Bandpass (0.05-120 Hz) -> Notch (60 Hz) -> Lowpass (150 Hz)

export function medianFilter(values: number[], kernel = 5): number[] {
  if (kernel <= 1) return values.slice();
  const half = Math.floor(kernel / 2);
  const out = new Array<number>(values.length);

  for (let i = 0; i < values.length; i++) {
    const window: number[] = [];
    for (let j = i - half; j <= i + half; j++) {
      const idx = Math.min(values.length - 1, Math.max(0, j));
      window.push(values[idx]);
    }
    window.sort((a, b) => a - b);
    out[i] = window[Math.floor(window.length / 2)];
  }

  return out;
}

type BiquadCoeffs = {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
};

function designLowpass(fs: number, fc: number, Q = 0.7071): BiquadCoeffs {
  const omega = (2 * Math.PI * fc) / fs;
  const sinw = Math.sin(omega);
  const cosw = Math.cos(omega);
  const alpha = sinw / (2 * Q);

  const b0 = (1 - cosw) / 2;
  const b1 = 1 - cosw;
  const b2 = (1 - cosw) / 2;
  const a0 = 1 + alpha;
  const a1 = -2 * cosw;
  const a2 = 1 - alpha;

  return { b0, b1, b2, a0, a1, a2 };
}

function designHighpass(fs: number, fc: number, Q = 0.7071): BiquadCoeffs {
  const omega = (2 * Math.PI * fc) / fs;
  const sinw = Math.sin(omega);
  const cosw = Math.cos(omega);
  const alpha = sinw / (2 * Q);

  const b0 = (1 + cosw) / 2;
  const b1 = -(1 + cosw);
  const b2 = (1 + cosw) / 2;
  const a0 = 1 + alpha;
  const a1 = -2 * cosw;
  const a2 = 1 - alpha;

  return { b0, b1, b2, a0, a1, a2 };
}

function designNotch(fs: number, fc: number, Q = 30): BiquadCoeffs {
  const omega = (2 * Math.PI * fc) / fs;
  const sinw = Math.sin(omega);
  const cosw = Math.cos(omega);
  const alpha = sinw / (2 * Q);

  const b0 = 1;
  const b1 = -2 * cosw;
  const b2 = 1;
  const a0 = 1 + alpha;
  const a1 = -2 * cosw;
  const a2 = 1 - alpha;

  return { b0, b1, b2, a0, a1, a2 };
}

function normalizeCoeffs(c: BiquadCoeffs) {
  const { b0, b1, b2, a0, a1, a2 } = c;
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

function applyBiquad(values: number[], coeffs: BiquadCoeffs): number[] {
  // Direct Form I implementation (normalized)
  const { b0, b1, b2, a1, a2 } = normalizeCoeffs(coeffs);
  const out = new Array<number>(values.length);
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;

  for (let n = 0; n < values.length; n++) {
    const x0 = values[n];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[n] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }

  return out;
}

function zeroPhaseIIR(values: number[], coeffs: BiquadCoeffs): number[] {
  // Simple forward-backward filtering for approximate zero-phase
  const forward = applyBiquad(values, coeffs);
  // reverse
  const rev = forward.slice().reverse();
  const back = applyBiquad(rev, coeffs);
  return back.reverse();
}

/**
 * Apply the full filter cascade to an array of samples.
 * Order: Median -> Bandpass (HP 0.05Hz, LP 120Hz) -> Notch 60Hz -> Lowpass 150Hz
 */
export function applyFilterCascade(values: number[], fs: number): number[] {
  if (!values || values.length === 0) return [];

  // 1) Median filter (kernel 5)
  let out = medianFilter(values, 5);

  // If sample rate is too low for some cuts, skip gracefully
  const nyq = fs / 2;

  // 2) Bandpass: implement as HP then LP
  if (0.05 < nyq && 120 < nyq) {
    const hp = designHighpass(fs, 0.05, 0.7071);
    out = zeroPhaseIIR(out, hp);
    const lp120 = designLowpass(fs, 120, 0.7071);
    out = zeroPhaseIIR(out, lp120);
  }

  // 3) Notch 60 Hz
  if (60 < nyq) {
    const notch = designNotch(fs, 60, 30);
    out = zeroPhaseIIR(out, notch);
  }

  // 4) Lowpass 150 Hz
  if (150 < nyq) {
    const lp150 = designLowpass(fs, 150, 0.7071);
    out = zeroPhaseIIR(out, lp150);
  }

  return out;
}

export default {
  medianFilter,
  applyFilterCascade,
};
