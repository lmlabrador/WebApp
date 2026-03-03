import type { AnalysisData } from "../utils/parseMicroSdBin";

function getArtifactColor(severity: string): string {
  switch (severity) {
    case "low":
      return "#ffcc00";
    case "medium":
      return "#ff9500";
    case "high":
      return "#ff3b30";
    default:
      return "#af52de";
  }
}

function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

interface AnalysisPanelProps {
  analysis: AnalysisData | null;
  onArtifactClick?: (tSec: number) => void;
}

export default function AnalysisPanel({
  analysis,
  onArtifactClick,
}: AnalysisPanelProps) {
  if (!analysis) {
    return (
      <div className="apple-card h-full p-4 flex items-center justify-center">
        <div
          className="text-xs text-center"
          style={{ color: "var(--tertiary-label)" }}
        >
          Upload ECG data to see analysis
        </div>
      </div>
    );
  }

  return (
    <div className="apple-card flex flex-col h-full p-4 overflow-hidden">
      {/* Heart Rate Section */}
      <div
        className="mb-4 pb-4 border-b"
        style={{ borderColor: "var(--separator)" }}
      >
        <h3
          className="text-sm font-semibold mb-3"
          style={{ color: "var(--label)" }}
        >
          Heart Rate
        </h3>

        <div className="grid grid-cols-3 gap-2">
          <div className="apple-card p-3 text-center">
            <div
              className="text-xs font-medium mb-1"
              style={{ color: "var(--tertiary-label)" }}
            >
              Min
            </div>
            <div
              className="text-lg font-semibold"
              style={{ color: "var(--label)" }}
            >
              {analysis.heartRateMin}
            </div>
            <div className="text-xs" style={{ color: "var(--tertiary-label)" }}>
              BPM
            </div>
          </div>

          <div className="apple-card p-3 text-center">
            <div
              className="text-xs font-medium mb-1"
              style={{ color: "var(--tertiary-label)" }}
            >
              Avg
            </div>
            <div className="text-lg font-semibold" style={{ color: "#ff3b30" }}>
              {analysis.heartRate}
            </div>
            <div className="text-xs" style={{ color: "var(--tertiary-label)" }}>
              BPM
            </div>
          </div>

          <div className="apple-card p-3 text-center">
            <div
              className="text-xs font-medium mb-1"
              style={{ color: "var(--tertiary-label)" }}
            >
              Max
            </div>
            <div
              className="text-lg font-semibold"
              style={{ color: "var(--label)" }}
            >
              {analysis.heartRateMax}
            </div>
            <div className="text-xs" style={{ color: "var(--tertiary-label)" }}>
              BPM
            </div>
          </div>
        </div>
      </div>

      {/* Artifacts Section */}
      <div className="flex flex-col flex-1 overflow-hidden min-h-0">
        <div className="flex items-center justify-between mb-3">
          <h3
            className="text-sm font-semibold"
            style={{ color: "var(--label)" }}
          >
            Artifacts
          </h3>
          {analysis.artifacts.length > 0 && (
            <span
              className="text-xs px-2 py-0.5 rounded-full font-medium"
              style={{
                background: "rgba(255, 59, 48, 0.12)",
                color: "var(--cornell-red)",
              }}
            >
              {analysis.artifacts.length}
            </span>
          )}
        </div>

        {analysis.artifacts.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-center min-h-0">
            <div>
              <svg
                className="w-10 h-10 mx-auto mb-2"
                style={{ color: "var(--timberwolf)" }}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.5}
                  d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
              <p className="text-xs" style={{ color: "var(--tertiary-label)" }}>
                No artifacts detected
              </p>
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto space-y-2 custom-scrollbar min-h-0">
            {analysis.artifacts.map((artifact) => {
              const color = getArtifactColor(artifact.severity);

              return (
                <button
                  key={artifact.id}
                  type="button"
                  onClick={() => onArtifactClick?.(artifact.tSec)}
                  className="w-full text-left rounded-xl px-3 py-2 transition-all hover:opacity-80 active:scale-95"
                  style={{
                    background: `${color}15`,
                    border: `1px solid ${color}40`,
                  }}
                  data-testid={`artifact-${artifact.id}`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-sm font-medium" style={{ color }}>
                      {artifact.label}
                    </span>
                    <span
                      className="text-xs px-1.5 py-0.5 rounded"
                      style={{
                        background: "var(--secondary-bg)",
                        color: "var(--tertiary-label)",
                      }}
                    >
                      {Math.round(artifact.confidence * 100)}%
                    </span>
                  </div>
                  <div
                    className="text-xs"
                    style={{ color: "var(--tertiary-label)" }}
                  >
                    {formatTime(artifact.tSec)} +{" "}
                    {formatTime(artifact.durationSec)}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
