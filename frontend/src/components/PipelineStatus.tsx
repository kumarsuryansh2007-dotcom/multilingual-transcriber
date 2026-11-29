"use client";

import type { JobStatus } from "@/types/transcript";

const STEPS: { key: JobStatus; label: string }[] = [
  { key: "normalizing", label: "Normalize" },
  { key: "diarizing", label: "Speakers" },
  { key: "transcribing", label: "Transcribe" },
  { key: "completed", label: "Done" },
];

function stageIndex(status: JobStatus): number {
  if (status === "completed") return 3;
  if (status === "transcribing" || status === "summarizing") return 2;
  if (status === "diarizing") return 1;
  if (status === "normalizing" || status === "queued") return 0;
  return -1;
}

export function PipelineStatus({ status, progress }: { status: JobStatus; progress: number }) {
  if (status === "failed") {
    return <p className="text-[13px] text-[#f0a8a8]">Transcription stopped before it finished.</p>;
  }

  const current = stageIndex(status);
  const isComplete = status === "completed";
  const width = isComplete ? 100 : Math.max(progress, status === "queued" ? 4 : 8);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-[12px]">
        {STEPS.map((step, index) => {
          const done = isComplete || index < current;
          const active = !isComplete && index === current;
          return (
            <span key={step.key} className="flex items-center gap-2">
              {index > 0 && <span className="text-[#3a3a3a]">/</span>}
              <span className={active ? "text-white" : done ? "text-[#8a8a8a]" : "text-[#4a4a4a]"}>{step.label}</span>
            </span>
          );
        })}
        <span className="ml-auto font-mono text-[#6f6f6f]">{isComplete ? "100" : width}%</span>
      </div>
      <div className="h-px overflow-hidden bg-white/10">
        <div className="h-px bg-white transition-all duration-300" style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}
