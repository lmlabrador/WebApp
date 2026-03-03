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

// Simple synthetic ECG in ADC counts (uint16)
function makeEcgCounts(totalSamples, fsHz, adcBits) {
  const max = (1 << adcBits) - 1;
  const mid = Math.floor(max / 2);

  const out = new Array(totalSamples);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / fsHz;

    // 60 bpm base rhythm -> 1 beat per sec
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

    // Convert to counts
    const amplitudeScale = 0.15; // scale to stay within ADC range
    let counts = mid + Math.round(v * (max * amplitudeScale));
    if (counts < 0) counts = 0;
    if (counts > max) counts = max;

    out[i] = counts;
  }

  return out;
}

function main() {
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  }

  const outName = process.argv[2] || "sample_blocks_v2.bin";
  const outPath = path.join(OUTPUT_DIR, outName);

  const adcResolution = Number(process.env.ADC_BITS || 12);
  const sampleRate = Number(process.env.FS || 500);
  const seconds = Number(process.env.SECONDS || 120);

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

  // FORCE 1 channel always
  const numChannels = 1;
  const totalSamples = Math.floor(sampleRate * seconds);

  // Build ECG samples for the single channel
  const ch0 = makeEcgCounts(totalSamples, sampleRate, adcResolution);

  // File header
  const header = Buffer.alloc(FILE_HEADER_SIZE, 0);
  let o = 0;

  header.writeUInt32LE(FILE_ID >>> 0, o);
  o += 4;

  header.writeUInt16LE(adcResolution & 0xffff, o);
  o += 2;

  header.writeUInt8(numChannels & 0xff, o);
  o += 1;

  header.writeUInt16LE(sampleRate & 0xffff, o);
  o += 2;

  // store Unix epoch milliseconds in uint64
  const startTimestamp = BigInt(Date.now());
  header.writeBigUInt64LE(startTimestamp, o);
  o += 8;

  header.writeUInt16LE(SAMPLES_PER_BLOCK & 0xffff, o);
  o += 2;

  // padding already zero until byte 508

  const headerCrc = crc32(header.subarray(0, 508));
  header.writeUInt32LE(headerCrc >>> 0, 508);

  // Blocks
  const blocks = [];
  blocks.push(header);

  const blocksNeeded = Math.ceil(totalSamples / SAMPLES_PER_BLOCK);

  for (let b = 0; b < blocksNeeded; b++) {
    const block = Buffer.alloc(BLOCK_SIZE, 0);

    const blockNumber = b >>> 0;
    const firstSampleIndex = (b * SAMPLES_PER_BLOCK) >>> 0;

    // timestamp of first sample: start + (index/fs)*1000
    const firstSampleTimestampMs =
      Number(startTimestamp) +
      Math.floor((firstSampleIndex / sampleRate) * 1000);

    // Block header (20 bytes)
    let bo = 0;

    block.writeUInt32LE(blockNumber, bo);
    bo += 4;

    block.writeUInt32LE(firstSampleIndex, bo);
    bo += 4;

    block.writeBigUInt64LE(BigInt(firstSampleTimestampMs), bo);
    bo += 8;

    // channel number always 0
    block.writeUInt8(0, bo);
    bo += 1;

    // 3 bytes padding remain 0
    bo += 3;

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

  console.log("Wrote single-channel BLOCK-FORMAT sample BIN:");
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
    totalBytes: FILE_HEADER_SIZE + blocksNeeded * BLOCK_SIZE,
  });
}

main();
