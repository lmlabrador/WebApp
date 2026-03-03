import ECGWaveformPanel from "./ECGWaveformPanel";
import AnalysisPanel from "./AnalysisPanel";
import { parseMicroSdBin } from "../utils/parseMicroSdBin";
import type {
  ActivityLogItem,
  ECGPoint,
  AnalysisData,
} from "../utils/parseMicroSdBin";
import { useMemo, useState } from "react";

export default function ECGReviewFromBin() {
  const [ecg, setEcg] = useState<Array<{ t: number; v: number }>>([]);

  const [activities, setActivities] = useState<ActivityLogItem[]>([]);
  const [analysis, setAnalysis] = useState<AnalysisData | null>(null);
  const [meta, setMeta] = useState<{
    adcBits: number;
    sampleRateHz: number;
    startUnixMs: number;
  } | null>(null);

  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(
    null,
  );
  const [selectedArtifactTime, setSelectedArtifactTime] = useState<
    number | null
  >(null);

  const selectedActivity = useMemo(() => {
    return activities.find((a) => a.id === selectedActivityId) ?? null;
  }, [activities, selectedActivityId]);

  // Prefer artifact selection over activity selection
  const jumpTime =
    selectedArtifactTime ?? (selectedActivity ? selectedActivity.tSec : null);
  const highlightDuration = selectedArtifactTime
    ? (analysis?.artifacts.find((a) => a.tSec === selectedArtifactTime)
        ?.durationSec ?? 1)
    : selectedActivity
      ? selectedActivity.durationSec
      : 8;

  const onUpload = async (file: File) => {
    const buf = await file.arrayBuffer();
    const parsed = parseMicroSdBin(buf);

    setEcg(parsed.ecg);
    setActivities(parsed.activities);
    setAnalysis(parsed.analysis);
    setMeta({
      adcBits: parsed.adcBits,
      sampleRateHz: parsed.sampleRateHz,
      startUnixMs: parsed.startUnixMs,
    });

    if (parsed.activities.length > 0) {
      setSelectedActivityId(parsed.activities[0].id);
    } else {
      setSelectedActivityId(null);
    }
    setSelectedArtifactTime(null);
  };

  return (
    <div className="grid grid-cols-12 gap-4">
      <div className="col-span-12 lg:col-span-3 frosted-glass rounded-2xl p-4 shadow-lg flex flex-col">
        <div className="mb-3">
          <h3
            className="text-md font-medium"
            style={{ color: "var(--eerie-black)" }}
          >
            BIN review
          </h3>
          <p className="text-sm" style={{ color: "var(--silver)" }}>
            Upload the Micro SD .bin to load ECG and activities.
          </p>
        </div>

        <input
          type="file"
          accept=".bin,application/octet-stream"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUpload(f);
          }}
          className="w-full text-sm"
        />

        {meta && (
          <div
            className="mt-3 rounded-xl p-3"
            style={{
              background: "rgba(255,255,255,0.04)",
              border: "1px solid rgba(255,255,255,0.10)",
            }}
          >
            <div className="text-xs" style={{ color: "var(--silver)" }}>
              fs: {meta.sampleRateHz} Hz
            </div>
            <div className="text-xs" style={{ color: "var(--silver)" }}>
              adc: {meta.adcBits} bits
            </div>
            <div className="text-xs" style={{ color: "var(--silver)" }}>
              start: {new Date(meta.startUnixMs).toLocaleString()}
            </div>
            <div className="text-xs" style={{ color: "var(--silver)" }}>
              activities: {activities.length}
            </div>
          </div>
        )}

        <div className="mt-4 flex-1 flex flex-col min-h-0 overflow-hidden">
          <div
            className="mb-2 text-sm font-medium"
            style={{ color: "var(--eerie-black)" }}
          >
            Activity log
          </div>

          <div
            className="space-y-2 flex-1 overflow-y-auto pr-1"
            style={{
              minHeight: "200px", // roughly 3 activity items @ ~66px each
            }}
          >
            {activities.length === 0 && (
              <div className="text-xs" style={{ color: "var(--silver)" }}>
                No activities found (block timestamp was 0 for all blocks).
              </div>
            )}

            {activities.map((a) => {
              const isActive = a.id === selectedActivityId;

              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => {
                    setSelectedActivityId(a.id);
                    setSelectedArtifactTime(null);
                  }}
                  className="w-full text-left rounded-xl px-3 py-2 transition-all"
                  style={{
                    background: isActive
                      ? "rgba(178, 34, 34, 0.10)"
                      : "rgba(255,255,255,0.04)",
                    border: isActive
                      ? "1px solid rgba(178, 34, 34, 0.35)"
                      : "1px solid rgba(255,255,255,0.10)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div
                      className="text-sm font-medium"
                      style={{ color: "var(--eerie-black)" }}
                    >
                      {a.label}
                    </div>
                    <div className="text-xs" style={{ color: "var(--silver)" }}>
                      t={a.tSec.toFixed(3)}s
                    </div>
                  </div>

                  <div
                    className="mt-1 text-xs"
                    style={{ color: "var(--silver)" }}
                  >
                    type={a.type} · dur={a.durationSec}s · block={a.blockNumber}{" "}
                    · pos={a.posInBlock}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="col-span-12 lg:col-span-5 flex flex-col">
        <ECGWaveformPanel
          title="ECG Waveform - Channel 1"
          subtitle={ecg.length ? "Loaded from BIN" : "Upload a BIN to view ECG"}
          data={ecg}
          yLabel="norm"
          jumpTo={jumpTime}
          highlightWindowSec={highlightDuration}
        />
      </div>

      <div className="col-span-12 lg:col-span-4 flex flex-col">
        <AnalysisPanel
          analysis={analysis}
          onArtifactClick={(tSec) => {
            setSelectedArtifactTime(tSec);
            setSelectedActivityId(null);
          }}
        />
      </div>
    </div>
  );
}
