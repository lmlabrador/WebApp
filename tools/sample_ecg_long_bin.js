const fs = require("fs");
const path = require("path");

const OUTPUT_DIR = path.resolve(__dirname, "..", "generated_bins");

const FILE_ID = 0x46696c65; // "File"
const FILE_HEADER_SIZE = 512;

const BLOCK_SIZE = 512;
const BLOCK_HEADER_SIZE = 20;
const SAMPLES_PER_BLOCK = 244;
const PAYLOAD_BYTES = SAMPLES_PER_BLOCK * 2; // 488
const CRC_OFFSET = 508;

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let j = 0; j < 8; j++) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Synthetic ECG in ADC counts (uint16)
function makeEcgCounts(totalSamples, fsHz, adcBits) {
  const max = (1 << adcBits) - 1;
  const mid = Math.floor(max / 2);
  const out = new Array(totalSamples);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / fsHz;
    const phase = t % 1.0;
    let v = 0;

    // P
    if (phase > 0.15 && phase < 0.22) {
      v += 0.12 * Math.sin(((phase - 0.15) / 0.07) * Math.PI);
    }
    // QRS
    if (phase > 0.38 && phase < 0.42) v -= 0.15;
    if (phase > 0.42 && phase < 0.44) v += 1.2;
    if (phase > 0.44 && phase < 0.48) v -= 0.35;
    // T
    if (phase > 0.6 && phase < 0.75) {
      v += 0.25 * Math.sin(((phase - 0.6) / 0.15) * Math.PI);
    }

    // baseline wander + tiny noise
    v += 0.05 * Math.sin(2 * Math.PI * 0.33 * t);
    v += 0.01 * Math.sin(2 * Math.PI * 22 * t);

    const amplitudeScale = 0.15;
    let counts = mid + Math.round(v * (max * amplitudeScale));
    if (counts < 0) counts = 0;
    if (counts > max) counts = max;

    out[i] = counts;
  }

  return out;
}

// Activity model: stored by timestamp-in-block-header + 3 flag bytes
// - timestamp field (uint64) is NONZERO only for activity blocks
// - flags bytes encode: [type, posInBlock, durationSec]
function makeActivitiesForOneMinute() {
  return [
    { type: 1, atSec: 10, durationSec: 6 },
    { type: 2, atSec: 25, durationSec: 8 },
    { type: 3, atSec: 50, durationSec: 5 },
  ];
}

function main() {
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

  const outName = process.argv[2] || "sample_1min_3acts.bin";
  const outPath = path.join(OUTPUT_DIR, outName);

  const adcResolution = Number(process.env.ADC_BITS || 12);
  const sampleRate = Number(process.env.FS || 500);
  const seconds = Number(process.env.SECONDS || 60);

  if (
    !Number.isFinite(adcResolution) ||
    adcResolution <= 0 ||
    adcResolution > 16
  ) {
    throw new Error("ADC_BITS must be between 1 and 16.");
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error("FS must be > 0.");
  }
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error("SECONDS must be > 0.");
  }

  const numChannels = 1;
  const totalSamples = Math.floor(sampleRate * seconds);
  const ch0 = makeEcgCounts(totalSamples, sampleRate, adcResolution);

  // ---- File header (exactly per your table) ----
  const header = Buffer.alloc(FILE_HEADER_SIZE, 0);
  let o = 0;

  header.writeUInt32LE(FILE_ID >>> 0, o);
  o += 4; // file id
  header.writeUInt16LE(adcResolution & 0xffff, o);
  o += 2; // ADC resolution
  header.writeUInt8(numChannels & 0xff, o);
  o += 1; // number of channels
  header.writeUInt16LE(sampleRate & 0xffff, o);
  o += 2; // samples per second

  const startTimestamp = BigInt(Date.now());
  header.writeBigUInt64LE(startTimestamp, o);
  o += 8; // logging start timestamp

  header.writeUInt16LE(SAMPLES_PER_BLOCK & 0xffff, o);
  o += 2; // samples per block

  // CRC over bytes [0..507]
  const headerCrc = crc32(header.subarray(0, 508));
  header.writeUInt32LE(headerCrc >>> 0, 508);

  const blocks = [];
  blocks.push(header);

  // Precompute activities -> map to which block they belong to
  const activities = makeActivitiesForOneMinute();

  // Map: blockIndex -> { type, posInBlock, durationSec, unixMs }
  const activityByBlock = new Map();

  for (const a of activities) {
    const sampleIndex = Math.round(a.atSec * sampleRate);
    const blockIndex = Math.floor(sampleIndex / SAMPLES_PER_BLOCK);
    const posInBlock = sampleIndex - blockIndex * SAMPLES_PER_BLOCK;

    const activityUnixMs = Number(startTimestamp) + Math.round(a.atSec * 1000);

    activityByBlock.set(blockIndex, {
      type: a.type,
      posInBlock: posInBlock,
      durationSec: a.durationSec,
      unixMs: activityUnixMs,
    });
  }

  // ---- Data blocks ----
  const blocksNeeded = Math.ceil(totalSamples / SAMPLES_PER_BLOCK);

  for (let b = 0; b < blocksNeeded; b++) {
    const block = Buffer.alloc(BLOCK_SIZE, 0);

    const blockNumber = b >>> 0;
    const firstSampleIndex = (b * SAMPLES_PER_BLOCK) >>> 0;

    // IMPORTANT per your requirement:
    // timestamp is 0 unless an activity exists in this block
    const act = activityByBlock.get(b);
    const timestampField = act ? BigInt(act.unixMs) : BigInt(0);

    // Block header (20 bytes)
    let bo = 0;

    block.writeUInt32LE(blockNumber, bo);
    bo += 4;
    block.writeUInt32LE(firstSampleIndex, bo);
    bo += 4;

    // timestamp field: 0 if no activity, else Unix ms when activity occurred
    block.writeBigUInt64LE(timestampField, bo);
    bo += 8;

    // channel number
    block.writeUInt8(0, bo);
    bo += 1;

    // 3 padding bytes used as activity flags
    // [0]=activityType, [1]=posInBlock, [2]=durationSec
    if (act) {
      block.writeUInt8(act.type & 0xff, bo);
      bo += 1;
      block.writeUInt8(act.posInBlock & 0xff, bo);
      bo += 1;
      block.writeUInt8(act.durationSec & 0xff, bo);
      bo += 1;
    } else {
      block.writeUInt8(0, bo);
      bo += 1;
      block.writeUInt8(0, bo);
      bo += 1;
      block.writeUInt8(0, bo);
      bo += 1;
    }

    // Payload at offset 20
    const payloadStart = BLOCK_HEADER_SIZE;

    for (let i = 0; i < SAMPLES_PER_BLOCK; i++) {
      const si = firstSampleIndex + i;
      const value = si < totalSamples ? ch0[si] : ch0[totalSamples - 1];
      block.writeUInt16LE(value & 0xffff, payloadStart + i * 2);
    }

    // Block CRC over bytes [0..507]
    const blockCrc = crc32(block.subarray(0, 508));
    block.writeUInt32LE(blockCrc >>> 0, CRC_OFFSET);

    blocks.push(block);
  }

  fs.writeFileSync(outPath, Buffer.concat(blocks));

  console.log("Wrote BLOCK-FORMAT sample BIN (timestamps only when activity):");
  console.log(outPath);
  console.log({
    adcResolution,
    numChannels,
    sampleRate,
    seconds,
    totalSamples,
    samplesPerBlock: SAMPLES_PER_BLOCK,
    blocks: blocksNeeded,
    fileHeaderCrc32: "0x" + headerCrc.toString(16).padStart(8, "0"),
    startTimestampMs: startTimestamp.toString(),
    activities,
    totalBytes: FILE_HEADER_SIZE + blocksNeeded * BLOCK_SIZE,
  });
}

main();
