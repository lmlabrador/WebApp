// export type ECGPoint = { t: number; v: number };

// export type ActivityLogItem = {
//   id: string;
//   type: number;
//   label: string;
//   tSec: number; // seconds from start (for chart jump)
//   unixMs: number; // absolute time from block timestamp
//   durationSec: number; // highlight window length (seconds)
//   sampleIndex: number; // exact location
//   blockNumber: number;
//   posInBlock: number;
// };

// export type ParsedMicroSdBin = {
//   fileId: number;
//   adcBits: number;
//   numChannels: number;
//   sampleRateHz: number;
//   startUnixMs: number; // Logging start timestamp from header
//   samplesPerBlock: number; // should be 244
//   ecg: ECGPoint[]; // channel 0 waveform in "counts" mapped to volts-ish
//   activities: ActivityLogItem[];
// };

// const FILE_HEADER_SIZE = 512;
// const BLOCK_SIZE = 512;
// const BLOCK_HEADER_SIZE = 19;
// const PAYLOAD_SIZE = 489; // 326 12-bit samples packed
// const CRC_OFFSET = 508;

// function u64ToNumber(
//   view: DataView,
//   offset: number,
//   littleEndian = true,
// ): number {
//   // Assumes within JS safe integer range (Unix ms is fine)
//   const lo = view.getUint32(offset + (littleEndian ? 0 : 4), littleEndian);
//   const hi = view.getUint32(offset + (littleEndian ? 4 : 0), littleEndian);
//   return hi * 2 ** 32 + lo;
// }

// function activityCodeToActivityType(code: number): string {
//   // Get the activity type (Crying, Eating, Sleep) from the code
//   switch (code) {
//     case 0x81: // 1000 0001
//     case 0x41: // 0100 0001
//       return "Crying";
//     case 0x82: // 1000 0010
//     case 0x42: // 0100 0010
//       return "Eating";
//     case 0x84: // 1000 0100
//     case 0x44: // 0100 0100
//       return "Sleep";
//     case 0x55: // 0101 0101
//       return "End Session";
//     default:
//       return `Activity (0x${code.toString(16).padStart(2, "0")})`;
//   }
// }

// function isStartCode(code: number): boolean {
//   // Start codes have bit 7 set: 0x81, 0x82, 0x84
//   return (code & 0x80) === 0x80 && code !== 0x55;
// }

// function unpack12BitSamples(buffer: Uint8Array): number[] {
//   // Unpack 326 samples of 12-bit data from 489 bytes
//   // 4 samples per 48 bits (6 bytes)
//   const samples: number[] = [];
//   let bitIndex = 0;

//   for (let i = 0; i < 326; i++) {
//     let value = 0;
//     for (let b = 0; b < 12; b++) {
//       const byteOffset = Math.floor((bitIndex + b) / 8);
//       const bitOffset = (bitIndex + b) % 8;
//       const bit = (buffer[byteOffset] >> bitOffset) & 1;
//       value |= bit << b;
//     }
//     samples.push(value);
//     bitIndex += 12;
//   }

//   return samples;
// }

// /**
//  * Parses your Micro SD BIN format:
//  *
//  * File Header (512 bytes):
//  * - uint32 fileId ("File" = 0x46696C65)
//  * - uint16 ADC resolution (e.g., 12)
//  * - uint8 numChannels
//  * - uint16 sampleRateHz
//  * - uint64 loggingStartTimestampMs
//  * - uint16 samplesPerBlock (326)
//  * - padding (489 bytes)
//  * - uint32 crc
//  *
//  * Blocks (512 bytes each):
//  * Header (19 bytes):
//  * - uint32 blockNumber
//  * - uint32 firstSampleIndex
//  * - uint64 timestampOfFirstSampleInBlock
//  * - uint8 connectionStatus (1=connected, 0=disconnected)
//  * - uint8 activityCode (see Activity Codes)
//  * - uint8 padding/future flags
//  *
//  * Payload:
//  * - 326 × 12-bit samples packed (489 bytes)
//  *
//  * CRC:
//  * - uint32 (ignored here)
//  */

// export function parseMicroSdBin(arrayBuffer: ArrayBuffer): ParsedMicroSdBin {
//   if (arrayBuffer.byteLength < FILE_HEADER_SIZE) {
//     throw new Error("File too small to contain header.");
//   }

//   const view = new DataView(arrayBuffer);

//   // --- File header offsets (match your generator/table) ---
//   // 0: fileId u32
//   // 4: adcBits u16
//   // 6: numChannels u8
//   // 7: sampleRateHz u16
//   // 9: startUnixMs u64
//   // 17: samplesPerBlock u16
//   const fileId = view.getUint32(0, true);
//   const adcBits = view.getUint16(4, true);
//   const numChannels = view.getUint8(6);
//   const sampleRateHz = view.getUint16(7, true);
//   const startUnixMs = u64ToNumber(view, 9, true);
//   const samplesPerBlock = view.getUint16(17, true);

//   if (samplesPerBlock !== 326) {
//     // still parse, but warn via error to catch mismatch early
//     throw new Error(
//       `Unexpected samplesPerBlock=${samplesPerBlock}. Expected 326.`,
//     );
//   }
//   if (sampleRateHz <= 0) {
//     throw new Error("Invalid sampleRateHz in header.");
//   }
//   if (adcBits <= 0 || adcBits > 16) {
//     throw new Error("Invalid adcBits in header.");
//   }

//   // Keep raw 12-bit values (0-4095) without normalization

//   // Parse blocks
//   const totalBlocks = Math.floor(
//     (arrayBuffer.byteLength - FILE_HEADER_SIZE) / BLOCK_SIZE,
//   );
//   if (totalBlocks <= 0) {
//     return {
//       fileId,
//       adcBits,
//       numChannels,
//       sampleRateHz,
//       startUnixMs,
//       samplesPerBlock,
//       ecg: [],
//       activities: [],
//     };
//   }

//   const ecg: ECGPoint[] = [];
//   const activityRawEvents: Array<{
//     code: number;
//     tSec: number;
//     sampleIndex: number;
//     blockNumber: number;
//     blockTimestampMs: number;
//   }> = [];

//   // Parse all blocks and collect raw activity events
//   for (let b = 0; b < totalBlocks; b++) {
//     const blockBase = FILE_HEADER_SIZE + b * BLOCK_SIZE;

//     // --- Block header (19 bytes) ---
//     const blockNumber = view.getUint32(blockBase + 0, true);
//     const firstSampleIndex = view.getUint32(blockBase + 4, true);
//     const blockTimestampMs = u64ToNumber(view, blockBase + 8, true);
//     const activityCode = view.getUint8(blockBase + 17);
//     // const padding = view.getUint8(blockBase + 18); // unused

//     // --- Payload: 489 bytes of 12-bit packed samples ---
//     const payloadBase = blockBase + BLOCK_HEADER_SIZE;
//     const payloadBytes = new Uint8Array(arrayBuffer, payloadBase, PAYLOAD_SIZE);
//     const samples12bit = unpack12BitSamples(payloadBytes);

//     // Add ECG samples with raw 12-bit values
//     for (let i = 0; i < samples12bit.length; i++) {
//       const v = samples12bit[i]; // Raw 12-bit value (0-4095)

//       const sampleIndex = firstSampleIndex + i;
//       const t = sampleIndex / sampleRateHz;

//       ecg.push({ t, v });
//     }

//     // Collect raw activity event
//     if (activityCode !== 0) {
//       const sampleIndex = firstSampleIndex;
//       const tSec = sampleIndex / sampleRateHz;

//       activityRawEvents.push({
//         code: activityCode,
//         tSec,
//         sampleIndex,
//         blockNumber,
//         blockTimestampMs,
//       });
//     }

//     // CRC exists at blockBase+508..511; ignored here
//     void CRC_OFFSET;
//   }

//   // --- Pair up Start/Stop codes and create activity ranges ---
//   const activities: ActivityLogItem[] = [];
//   const pendingStarts = new Map<string, (typeof activityRawEvents)[0]>(); // key = activity type

//   for (const event of activityRawEvents) {
//     const actType = activityCodeToActivityType(event.code);
//     const isStart = isStartCode(event.code);

//     if (isStart) {
//       // Store start event
//       pendingStarts.set(actType, event);
//     } else {
//       // Look for matching start event
//       const startEvent = pendingStarts.get(actType);
//       if (startEvent) {
//         // Create activity range
//         const durationSec = event.tSec - startEvent.tSec;
//         activities.push({
//           id: `${actType}_${startEvent.blockNumber}_${startEvent.sampleIndex}`,
//           type: startEvent.code, // store start code as the type
//           label: `${actType}`,
//           tSec: startEvent.tSec,
//           unixMs: startEvent.blockTimestampMs,
//           durationSec: Math.max(durationSec, 0),
//           sampleIndex: startEvent.sampleIndex,
//           blockNumber: startEvent.blockNumber,
//           posInBlock: 0,
//         });
//         pendingStarts.delete(actType);
//       } else {
//         // Orphaned stop event - create a point activity
//         activities.push({
//           id: `${actType}_stop_${event.blockNumber}_${event.sampleIndex}`,
//           type: event.code,
//           label: `${actType} (Stop only)`,
//           tSec: event.tSec,
//           unixMs: event.blockTimestampMs,
//           durationSec: 0,
//           sampleIndex: event.sampleIndex,
//           blockNumber: event.blockNumber,
//           posInBlock: 0,
//         });
//       }
//     }
//   }

//   // Handle any unmatched start events as point activities
//   for (const [actType, startEvent] of pendingStarts) {
//     activities.push({
//       id: `${actType}_orphan_${startEvent.blockNumber}_${startEvent.sampleIndex}`,
//       type: startEvent.code,
//       label: `${actType} (Start only)`,
//       tSec: startEvent.tSec,
//       unixMs: startEvent.blockTimestampMs,
//       durationSec: 0,
//       sampleIndex: startEvent.sampleIndex,
//       blockNumber: startEvent.blockNumber,
//       posInBlock: 0,
//     });
//   }

//   // Sort activities by time (helpful for UI)
//   activities.sort((a, b) => a.tSec - b.tSec);

//   return {
//     fileId,
//     adcBits,
//     numChannels,
//     sampleRateHz,
//     startUnixMs,
//     samplesPerBlock,
//     ecg,
//     activities,
//   };
// }

export type ECGPoint = { t: number; v: number };

export type ActivityLogItem = {
  id: string;
  type?: number;
  label: string;
  tSec: number;
  unixMs?: number;
  durationSec: number;
  sampleIndex?: number;
  blockNumber?: number;
  posInBlock?: number;
  confidence?: number;
};

export type ArtifactItem = {
  id: string;
  label: string;
  tSec: number;
  durationSec: number;
  severity: "low" | "medium" | "high";
  confidence: number;
};

export type AnalysisData = {
  heartRate: number; // beats per minute
  heartRateMin: number;
  heartRateMax: number;
  artifacts: ArtifactItem[];
};

export type ParsedMicroSdBin = {
  fileId: number;
  adcBits: number;
  numChannels: number;
  sampleRateHz: number;
  startUnixMs: number;
  samplesPerBlock: number;
  ecg: ECGPoint[];
  activities: ActivityLogItem[];
  analysis: AnalysisData;
};

const FILE_HEADER_SIZE = 512;
const BLOCK_SIZE = 512;
const BLOCK_HEADER_SIZE = 19;
const PAYLOAD_SIZE = 489;
const CRC_OFFSET = 508;

function u64ToNumber(
  view: DataView,
  offset: number,
  littleEndian = true,
): number {
  const lo = view.getUint32(offset + (littleEndian ? 0 : 4), littleEndian);
  const hi = view.getUint32(offset + (littleEndian ? 4 : 0), littleEndian);
  return hi * 2 ** 32 + lo;
}

function activityCodeToActivityType(code: number): string {
  switch (code) {
    case 0x81:
    case 0x41:
      return "Crying";
    case 0x82:
    case 0x42:
      return "Eating";
    case 0x84:
    case 0x44:
      return "Sleep";
    case 0x55:
      return "End Session";
    default:
      return `Activity (0x${code.toString(16).padStart(2, "0")})`;
  }
}

function isStartCode(code: number): boolean {
  return (code & 0x80) === 0x80 && code !== 0x55;
}

function unpack12BitSamples(buffer: Uint8Array): number[] {
  const samples: number[] = [];
  let bitIndex = 0;

  for (let i = 0; i < 326; i++) {
    let value = 0;
    for (let b = 0; b < 12; b++) {
      const byteOffset = Math.floor((bitIndex + b) / 8);
      const bitOffset = (bitIndex + b) % 8;
      const bit = (buffer[byteOffset] >> bitOffset) & 1;
      value |= bit << b;
    }
    samples.push(value);
    bitIndex += 12;
  }

  return samples;
}

/**
 * Detects QRS complexes (heartbeats) using a simple peak detection algorithm
 * Returns indices of detected beats
 */
function detectHeartbeats(
  values: Float64Array,
  sampleRateHz: number,
): number[] {
  const beats: number[] = [];

  // Simple peak detection: look for local maxima above a threshold
  // Window for local max detection depends on heart rate (30-250 bpm realistic)
  const minBeatIntervalSamples = Math.floor(sampleRateHz * 0.24); // 250 bpm max

  // Calculate stats for threshold
  let minVal = values[0];
  let maxVal = values[0];
  for (let i = 0; i < values.length; i++) {
    if (values[i] < minVal) minVal = values[i];
    if (values[i] > maxVal) maxVal = values[i];
  }

  const range = maxVal - minVal;
  const threshold = minVal + range * 0.6; // 60% threshold

  let lastBeatIdx = -minBeatIntervalSamples;

  // Simple peak detection
  for (let i = 1; i < values.length - 1; i++) {
    if (
      values[i] > threshold &&
      values[i] > values[i - 1] &&
      values[i] > values[i + 1]
    ) {
      if (i - lastBeatIdx >= minBeatIntervalSamples) {
        beats.push(i);
        lastBeatIdx = i;
      }
    }
  }

  return beats;
}

/**
 * Detects artifacts based on signal abnormalities
 */
function detectArtifacts(
  values: Float64Array,
  times: Float64Array,
  sampleRateHz: number,
): ArtifactItem[] {
  const artifacts: ArtifactItem[] = [];

  if (values.length < 100) return artifacts;

  // Calculate statistics
  let sum = 0;
  let minVal = values[0];
  let maxVal = values[0];

  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (values[i] < minVal) minVal = values[i];
    if (values[i] > maxVal) maxVal = values[i];
  }

  const mean = sum / values.length;
  let variance = 0;
  for (let i = 0; i < values.length; i++) {
    variance += (values[i] - mean) ** 2;
  }
  variance /= values.length;
  const stdDev = Math.sqrt(variance);

  // Detect unusual peaks (potential noise/artifacts)
  const peakThreshold = mean + 3 * stdDev;
  const windowSize = Math.floor(sampleRateHz * 0.5); // 500ms window

  let artifactCount = 0;
  for (let i = 0; i < values.length - windowSize; i += windowSize) {
    let windowMax = values[i];
    let windowOverThreshold = 0;

    for (let j = i; j < i + windowSize && j < values.length; j++) {
      if (values[j] > peakThreshold) {
        windowOverThreshold++;
      }
      if (values[j] > windowMax) windowMax = values[j];
    }

    // If too many samples exceed the peak threshold, it's likely an artifact
    if (windowOverThreshold > windowSize * 0.1) {
      const severity =
        windowOverThreshold > windowSize * 0.3
          ? ("high" as const)
          : windowOverThreshold > windowSize * 0.2
            ? ("medium" as const)
            : ("low" as const);

      artifactCount++;
      artifacts.push({
        id: `artifact_${artifactCount}`,
        label: `Artifact (${severity})`,
        tSec: times[i],
        durationSec: windowSize / sampleRateHz,
        severity,
        confidence: Math.min(
          0.95,
          0.5 + (windowOverThreshold / windowSize) * 0.5,
        ),
      });
    }
  }

  return artifacts;
}

export function parseMicroSdBin(arrayBuffer: ArrayBuffer): ParsedMicroSdBin {
  if (arrayBuffer.byteLength < FILE_HEADER_SIZE) {
    throw new Error("File too small to contain header.");
  }

  const view = new DataView(arrayBuffer);

  const fileId = view.getUint32(0, true);
  const adcBits = view.getUint16(4, true);
  const numChannels = view.getUint8(6);
  const sampleRateHz = view.getUint16(7, true);
  const startUnixMs = u64ToNumber(view, 9, true);
  const samplesPerBlock = view.getUint16(17, true);

  if (samplesPerBlock !== 326) {
    throw new Error(
      `Unexpected samplesPerBlock=${samplesPerBlock}. Expected 326.`,
    );
  }
  if (sampleRateHz <= 0) {
    throw new Error("Invalid sampleRateHz in header.");
  }
  if (adcBits <= 0 || adcBits > 16) {
    throw new Error("Invalid adcBits in header.");
  }

  const totalBlocks = Math.floor(
    (arrayBuffer.byteLength - FILE_HEADER_SIZE) / BLOCK_SIZE,
  );
  if (totalBlocks <= 0) {
    return {
      fileId,
      adcBits,
      numChannels,
      sampleRateHz,
      startUnixMs,
      samplesPerBlock,
      ecg: [],
      activities: [],
      analysis: {
        heartRate: 0,
        heartRateMin: 0,
        heartRateMax: 0,
        artifacts: [],
      },
    };
  }

  const ecg: ECGPoint[] = [];
  const activityRawEvents: Array<{
    code: number;
    tSec: number;
    sampleIndex: number;
    blockNumber: number;
    blockTimestampMs: number;
  }> = [];

  for (let b = 0; b < totalBlocks; b++) {
    const blockBase = FILE_HEADER_SIZE + b * BLOCK_SIZE;
    const blockNumber = view.getUint32(blockBase + 0, true);
    const firstSampleIndex = view.getUint32(blockBase + 4, true);
    const blockTimestampMs = u64ToNumber(view, blockBase + 8, true);
    const activityCode = view.getUint8(blockBase + 17);

    const payloadBase = blockBase + BLOCK_HEADER_SIZE;
    const payloadBytes = new Uint8Array(arrayBuffer, payloadBase, PAYLOAD_SIZE);
    const samples12bit = unpack12BitSamples(payloadBytes);

    for (let i = 0; i < samples12bit.length; i++) {
      const v = samples12bit[i];
      const sampleIndex = firstSampleIndex + i;
      const t = sampleIndex / sampleRateHz;
      ecg.push({ t, v });
    }

    if (activityCode !== 0) {
      const sampleIndex = firstSampleIndex;
      const tSec = sampleIndex / sampleRateHz;
      activityRawEvents.push({
        code: activityCode,
        tSec,
        sampleIndex,
        blockNumber,
        blockTimestampMs,
      });
    }

    void CRC_OFFSET;
  }

  const activities: ActivityLogItem[] = [];
  const pendingStarts = new Map<string, (typeof activityRawEvents)[0]>();

  for (const event of activityRawEvents) {
    const actType = activityCodeToActivityType(event.code);
    const isStart = isStartCode(event.code);

    if (isStart) {
      pendingStarts.set(actType, event);
    } else {
      const startEvent = pendingStarts.get(actType);
      if (startEvent) {
        const durationSec = event.tSec - startEvent.tSec;
        activities.push({
          id: `${actType}_${startEvent.blockNumber}_${startEvent.sampleIndex}`,
          type: startEvent.code,
          label: actType,
          tSec: startEvent.tSec,
          unixMs: startEvent.blockTimestampMs,
          durationSec: Math.max(durationSec, 0),
          sampleIndex: startEvent.sampleIndex,
          blockNumber: startEvent.blockNumber,
          posInBlock: 0,
        });
        pendingStarts.delete(actType);
      }
    }
  }

  for (const [actType, startEvent] of pendingStarts) {
    activities.push({
      id: `${actType}_orphan_${startEvent.blockNumber}_${startEvent.sampleIndex}`,
      type: startEvent.code,
      label: `${actType} (Start only)`,
      tSec: startEvent.tSec,
      unixMs: startEvent.blockTimestampMs,
      durationSec: 0,
      sampleIndex: startEvent.sampleIndex,
      blockNumber: startEvent.blockNumber,
      posInBlock: 0,
    });
  }

  activities.sort((a, b) => a.tSec - b.tSec);

  // Prepare data for analysis (convert to Float64Array)
  const times = new Float64Array(ecg.length);
  const values = new Float64Array(ecg.length);
  for (let i = 0; i < ecg.length; i++) {
    times[i] = ecg[i].t;
    values[i] = ecg[i].v;
  }

  // Detect heartbeats and calculate heart rate
  const beatIndices = detectHeartbeats(values, sampleRateHz);
  let heartRateAvg = 60; // default fallback
  let heartRateMin = 60;
  let heartRateMax = 60;

  if (beatIndices.length > 1) {
    // Calculate intervals between beats in seconds
    const intervals: number[] = [];
    for (let i = 1; i < beatIndices.length; i++) {
      const intervalSamples = beatIndices[i] - beatIndices[i - 1];
      const intervalSec = intervalSamples / sampleRateHz;
      intervals.push(intervalSec);
    }

    // Calculate heart rate from intervals (60 seconds / interval)
    const heartRates = intervals.map((interval) => 60 / interval);
    heartRateAvg = heartRates.reduce((a, b) => a + b, 0) / heartRates.length;
    heartRateMin = Math.min(...heartRates);
    heartRateMax = Math.max(...heartRates);
  }

  // Detect artifacts
  const artifacts = detectArtifacts(values, times, sampleRateHz);

  return {
    fileId,
    adcBits,
    numChannels,
    sampleRateHz,
    startUnixMs,
    samplesPerBlock,
    ecg,
    activities,
    analysis: {
      heartRate: Math.round(heartRateAvg),
      heartRateMin: Math.round(heartRateMin),
      heartRateMax: Math.round(heartRateMax),
      artifacts,
    },
  };
}
