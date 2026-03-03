import math
import random
import struct
import time
import zlib
from dataclasses import dataclass
from typing import List, Tuple

# =========================
# Your SD format constants
# =========================
FILE_HEADER_SIZE = 512
BLOCK_SIZE = 512
BLOCK_HEADER_SIZE = 19
CRC_OFFSET = 508

SAMPLES_PER_BLOCK = 326
PAYLOAD_SIZE = 489  # 326 * 12 / 8 = 489 bytes

FILE_ID = 0x46696C65  # "File"

# Activity codes
START_CRYING = 0x81
STOP_CRYING  = 0x41
START_EATING = 0x82
STOP_EATING  = 0x42
START_SLEEP  = 0x84
STOP_SLEEP   = 0x44
END_SESSION  = 0x55


# =========================
# Utilities
# =========================
def u16(x: int) -> int:
    return x & 0xFFFF

def u32(x: int) -> int:
    return x & 0xFFFFFFFF

def u64(x: int) -> int:
    return x & 0xFFFFFFFFFFFFFFFF

def clamp_int(x: int, lo: int, hi: int) -> int:
    return max(lo, min(hi, x))

def crc32_bytes(data: bytes) -> int:
    return zlib.crc32(data) & 0xFFFFFFFF


# =========================
# IMPORTANT: packer that matches your TS unpack12BitSamples()
# =========================
def pack_12bit_lsb_stream(samples: List[int]) -> bytes:
    """
    Pack 12-bit samples into a contiguous bitstream, LSB-first per sample,
    exactly matching your TS unpacker:

      for each sample:
        for b in 0..11:
          bit = (sample >> b) & 1
          write bit into stream at current bitIndex (LSB-first)
        bitIndex += 12

    This produces exactly len(samples)*12/8 bytes when divisible.
    For 326 samples: 326*12 = 3912 bits = 489 bytes.
    """
    n = len(samples)
    total_bits = n * 12
    total_bytes = (total_bits + 7) // 8
    out = bytearray(total_bytes)

    bit_index = 0
    for s in samples:
        s &= 0xFFF
        for b in range(12):
            bit = (s >> b) & 1
            byte_off = bit_index // 8
            bit_off = bit_index % 8
            if bit:
                out[byte_off] |= (1 << bit_off)
            bit_index += 1

    return bytes(out)


# =========================
# ECG synthesis: returns ADC counts 0..4095
# =========================
def beat_template(phase: float) -> float:
    """
    Simple ECG-ish template in arbitrary units.
    phase in [0,1).
    """
    v = 0.0

    # P
    if 0.12 <= phase < 0.18:
        x = (phase - 0.12) / 0.06
        v += 0.25 * math.sin(math.pi * x)

    # Q
    if 0.28 <= phase < 0.30:
        x = (phase - 0.28) / 0.02
        v -= 0.40 * math.sin(math.pi * x)

    # R
    if 0.30 <= phase < 0.32:
        x = (phase - 0.30) / 0.02
        v += 2.00 * math.sin(math.pi * x)

    # S
    if 0.32 <= phase < 0.35:
        x = (phase - 0.32) / 0.03
        v -= 0.60 * math.sin(math.pi * x)

    # T
    if 0.55 <= phase < 0.70:
        x = (phase - 0.55) / 0.15
        v += 0.60 * math.sin(math.pi * x)

    return v


def generate_rr_intervals(duration_sec: float, base_hr_bpm: float,
                          irregular_window: Tuple[float, float]) -> List[float]:
    base_rr = 60.0 / base_hr_bpm
    rr: List[float] = []
    t = 0.0
    ir0, ir1 = irregular_window

    while t < duration_sec:
        interval = base_rr * random.uniform(0.96, 1.04)

        # Inject irregularity in the window
        if ir0 <= t <= ir1:
            r = random.random()
            if r < 0.12:
                interval *= random.uniform(0.55, 0.75)   # premature beat
            elif r < 0.18:
                interval *= random.uniform(1.35, 1.70)   # compensatory pause

        rr.append(interval)
        t += interval

    return rr


def synthesize_ecg_counts(
    fs: int,
    duration_sec: float,
    adc_bits: int = 12,
    base_hr_bpm: float = 140.0,
    irregular_window: Tuple[float, float] = (45.0, 55.0),
) -> List[int]:
    """
    Generate ECG samples directly as ADC codes in [0..2^adc_bits-1].
    """
    n = int(duration_sec * fs)
    max_code = (1 << adc_bits) - 1
    mid = max_code // 2  # ~2047

    rr = generate_rr_intervals(duration_sec, base_hr_bpm, irregular_window)

    beat_times = [0.0]
    for dt in rr:
        beat_times.append(beat_times[-1] + dt)

    # Tuning knobs (counts)
    qrs_amp = 650
    wander_amp = 35
    noise_amp = 18

    out: List[int] = []
    beat_idx = 0

    for i in range(n):
        t = i / fs

        while beat_idx + 1 < len(beat_times) and beat_times[beat_idx + 1] <= t:
            beat_idx += 1

        t0 = beat_times[beat_idx]
        t1 = beat_times[beat_idx + 1] if beat_idx + 1 < len(beat_times) else (t0 + 60.0 / base_hr_bpm)
        phase = (t - t0) / (t1 - t0) if t1 > t0 else 0.0
        phase %= 1.0

        shape = beat_template(phase)

        signal_counts = int(round(shape * (qrs_amp / 2.0)))
        wander = int(round(wander_amp * math.sin(2.0 * math.pi * 0.33 * t)))
        noise = random.randint(-noise_amp, noise_amp)

        code = mid + signal_counts + wander + noise
        code = clamp_int(code, 0, max_code)

        out.append(code)

    # hard guarantee
    mn, mx = min(out), max(out)
    if mn < 0 or mx > max_code:
        raise RuntimeError(f"ADC range violated: min={mn}, max={mx}, expected 0..{max_code}")

    return out


# =========================
# Activities (random)
# =========================
@dataclass
class ActivityEvent:
    sample_index: int
    code: int

def pick_random_activity_events(total_samples: int, fs: int) -> List[ActivityEvent]:
    events: List[ActivityEvent] = []

    pairs = [
        (START_CRYING, STOP_CRYING),
        (START_EATING, STOP_EATING),
        (START_SLEEP, STOP_SLEEP),
    ]
    random.shuffle(pairs)
    num_segments = random.randint(1, 3)

    used: List[Tuple[int, int]] = []

    for k in range(num_segments):
        start_code, stop_code = pairs[k]
        seg_len_sec = random.uniform(8.0, 25.0)
        seg_len = int(seg_len_sec * fs)

        start = random.randint(int(5 * fs), max(int(5 * fs), total_samples - seg_len - int(5 * fs)))
        stop = start + seg_len

        # avoid overlaps
        ok = True
        for a, b in used:
            if not (stop < a or start > b):
                ok = False
                break
        if not ok:
            continue

        used.append((start, stop))
        events.append(ActivityEvent(start, start_code))
        events.append(ActivityEvent(stop, stop_code))

    # end session at final sample
    events.append(ActivityEvent(total_samples - 1, END_SESSION))
    events.sort(key=lambda e: e.sample_index)
    return events


# =========================
# Writer
# =========================
def write_bin(
    out_path: str,
    fs: int = 500,
    duration_sec: float = 120.0,
    adc_bits: int = 12,
    num_channels: int = 3,
) -> None:
    total_samples = int(duration_sec * fs)
    start_unix_ms = int(time.time() * 1000)

    samples = synthesize_ecg_counts(
        fs=fs,
        duration_sec=duration_sec,
        adc_bits=adc_bits,
        base_hr_bpm=140.0,
        irregular_window=(45.0, 55.0),
    )

    events = pick_random_activity_events(total_samples, fs)

    # One activity code per block: keep earliest event per block
    event_by_block = {}
    for ev in events:
        blk = ev.sample_index // SAMPLES_PER_BLOCK
        if blk not in event_by_block:
            event_by_block[blk] = ev.code

    num_blocks = math.ceil(total_samples / SAMPLES_PER_BLOCK)

    with open(out_path, "wb") as f:
        # ---- File header (512) ----
        header = bytearray(FILE_HEADER_SIZE)
        struct.pack_into("<I", header, 0, u32(FILE_ID))
        struct.pack_into("<H", header, 4, u16(adc_bits))
        struct.pack_into("<B", header, 6, num_channels & 0xFF)
        struct.pack_into("<H", header, 7, u16(fs))
        struct.pack_into("<Q", header, 9, u64(start_unix_ms))
        struct.pack_into("<H", header, 17, u16(SAMPLES_PER_BLOCK))

        hdr_crc = crc32_bytes(bytes(header[0:CRC_OFFSET]))
        struct.pack_into("<I", header, CRC_OFFSET, u32(hdr_crc))
        f.write(header)

        # ---- Blocks ----
        max_code = (1 << adc_bits) - 1

        for b in range(num_blocks):
            block = bytearray(BLOCK_SIZE)

            first_sample_index = b * SAMPLES_PER_BLOCK
            blk_start_unix_ms = start_unix_ms + int((first_sample_index / fs) * 1000.0)

            conn = 1 if random.random() > 0.03 else 0
            act = event_by_block.get(b, 0)

            # Header (19 bytes)
            struct.pack_into("<I", block, 0, u32(b))
            struct.pack_into("<I", block, 4, u32(first_sample_index))
            struct.pack_into("<Q", block, 8, u64(blk_start_unix_ms))
            struct.pack_into("<B", block, 16, conn & 0xFF)
            struct.pack_into("<B", block, 17, act & 0xFF)
            struct.pack_into("<B", block, 18, 0)

            # Payload (326 samples => 489 bytes)
            blk_samples = samples[first_sample_index:first_sample_index + SAMPLES_PER_BLOCK]
            if len(blk_samples) < SAMPLES_PER_BLOCK:
                blk_samples += [0] * (SAMPLES_PER_BLOCK - len(blk_samples))

            blk_samples = [clamp_int(int(s), 0, max_code) for s in blk_samples]

            payload = pack_12bit_lsb_stream(blk_samples)
            if len(payload) != PAYLOAD_SIZE:
                raise RuntimeError(f"Payload length {len(payload)} != {PAYLOAD_SIZE}")

            payload_base = BLOCK_HEADER_SIZE
            block[payload_base:payload_base + PAYLOAD_SIZE] = payload

            # CRC32 over bytes 0..507
            blk_crc = crc32_bytes(bytes(block[0:CRC_OFFSET]))
            struct.pack_into("<I", block, CRC_OFFSET, u32(blk_crc))

            f.write(block)

    print(f"Wrote: {out_path}")
    print(f"  fs={fs} Hz, duration={duration_sec}s, total_samples={total_samples}")
    print(f"  samplesPerBlock={SAMPLES_PER_BLOCK}, blocks={num_blocks}")
    print(f"  sample min/max: {min(samples)} / {max(samples)}")
    print(f"  payload bytes/block: {PAYLOAD_SIZE}")
    print(f"  startUnixMs: {start_unix_ms}")


if __name__ == "__main__":
    random.seed(7)  # deterministic; remove/change for different randomness
    write_bin("test_infant_ecg_2min.bin", fs=500, duration_sec=120.0, adc_bits=12, num_channels=3)