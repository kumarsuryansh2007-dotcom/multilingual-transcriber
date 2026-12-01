"use client";

import { Check, Loader2 } from "lucide-react";
import type { JobStatus } from "@/types/transcript";

const STEPS: { key: JobStatus; label: string; detail: string }[] = [
  {
    key: "normalizing",
    label: "Prepare audio",
    detail: "Converting the recording into a format the speech model can read.",
  },
  {
    key: "diarizing",
    label: "Find speakers",
    detail: "Detecting who is talking, and where each person starts and stops.",
  },
  {
    key: "transcribing",
    label: "Transcribe",
    detail: "Writing the transcript. Longer recordings stay on this step.",
  },
  {
    key: "completed",
    label: "Ready",
    detail: "The transcript is ready to read.",
  },
];

function stageIndex(status: JobStatus): number {
  if (status === "completed") return 3;
  if (status === "transcribing" || status === "summarizing") return 2;
  if (status === "diarizing") return 1;
  if (status === "normalizing" || status === "queued") return 0;
  return -1;
}

export function PipelineStatus({
  status,
  progress,
  fileName,
}: {
  status: JobStatus;
  progress: number;
  fileName?: string;
}) {
  if (status === "failed") {
    return <p className="text-[13px] text-[#f0a8a8]">Transcription stopped before it finished.</p>;
  }

  const current = Math.max(0, stageIndex(status));
  const isComplete = status === "completed";
  const percent = isComplete ? 100 : Math.max(0, Math.min(100, progress));
  const bar = isComplete ? 100 : Math.max(percent, status === "queued" ? 6 : 10);
  const active = STEPS[current];
  const title = status === "queued" ? "Waiting to start" : active.label;
  const detail =
    status === "queued" ? "The recording is queued. Preparation starts in a moment." : active.detail;

  return (
    <div className="w-full max-w-[460px]">
      {fileName && <p className="truncate text-[13px] text-[#8a8a8a]">{fileName}</p>}
      <h2 className="mt-2 text-[28px] font-medium tracking-tight text-white">{title}</h2>
      <p className="mt-3 max-w-[420px] text-[14px] leading-6 text-[#9a9a9a]">{detail}</p>

      <div className="mt-8">
        <div className="mb-2 flex items-center justify-between text-[12px] text-[#8a8a8a]">
          <span>Overall</span>
          <span className="font-mono text-[13px] text-white">{percent}%</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-white transition-[width] duration-500"
            style={{ width: `${bar}%` }}
          />
        </div>
      </div>

      <ol className="mt-8 space-y-1">
        {STEPS.map((step, index) => {
          const done = isComplete || index < current;
          const running = !isComplete && index === current;
          return (
            <li
              key={step.key}
              aria-current={running ? "step" : undefined}
              className={`flex items-center gap-3 rounded-lg px-2 py-2.5 ${running ? "bg-white/[0.04]" : ""}`}
            >
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                  done
                    ? "border-white bg-white text-black"
                    : running
                      ? "border-white/40 text-white"
                      : "border-white/15 text-[#5c5c5c]"
                }`}
              >
                {done ? (
                  <Check className="h-3 w-3" />
                ) : running ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <span className="text-[10px]">{index + 1}</span>
                )}
              </span>
              <span className={`text-[13px] ${running || done ? "text-white" : "text-[#6a6a6a]"}`}>{step.label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
