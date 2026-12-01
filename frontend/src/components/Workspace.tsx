"use client";

import { Mic, Pause, Play, Square } from "lucide-react";
import { useState } from "react";
import { AudioUploader } from "@/components/AudioUploader";
import { LanguageSelector } from "@/components/LanguageSelector";
import { PipelineStatus } from "@/components/PipelineStatus";
import { SummaryStudio } from "@/components/SummaryStudio";
import TranscriptViewer from "@/components/TranscriptViewer";
import { Waveform } from "@/components/Waveform";
import { useLiveTranscription } from "@/hooks/use-live-transcription";
import { useTranscriptionJob } from "@/hooks/use-transcription-job";
import { formatElapsed } from "@/lib/format";
import type { LanguageSelection, SummaryLanguage, SummaryResult, SummaryStyle } from "@/types/transcript";
import { defaultLanguageSelection, selectionError } from "@/types/transcript";

type WorkspaceTab = "upload" | "live";

export default function Workspace() {
  const [tab, setTab] = useState<WorkspaceTab>("upload");
  const [selection, setSelection] = useState<LanguageSelection>(defaultLanguageSelection);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [summaryLanguage, setSummaryLanguage] = useState<SummaryLanguage>("en");
  const [summaryStyle, setSummaryStyle] = useState<SummaryStyle>("executive");
  const [uploadSummary, setUploadSummary] = useState<SummaryResult | null>(null);
  const [liveSummary, setLiveSummary] = useState<SummaryResult | null>(null);

  const upload = useTranscriptionJob();
  const live = useLiveTranscription(selection);
  const languageIssue = selectionError(selection);
  const controlsLocked = upload.isProcessing || live.phase !== "idle";

  const uploadRunning =
    tab === "upload" &&
    upload.job !== null &&
    upload.job.status !== "completed" &&
    upload.job.status !== "failed";
  const showUploadResults = tab === "upload" && upload.job?.status === "completed" && upload.job.segments.length > 0;
  const showLiveResults = tab === "live" && (live.segments.length > 0 || live.partial !== null);
  const hasDocument = showUploadResults || showLiveResults;
  const activeSegments = showLiveResults ? live.segments : showUploadResults ? upload.job?.segments ?? [] : [];
  const activeSummary = tab === "live" ? liveSummary : uploadSummary;

  const transcribe = () => {
    if (!audioFile || languageIssue) return;
    setUploadSummary(null);
    void upload.start(audioFile, selection);
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#0c0c0c] text-[#ececec] md:h-screen md:flex-row md:overflow-hidden">
      <aside className="flex w-full shrink-0 flex-col border-b border-white/10 md:h-screen md:w-[272px] md:overflow-y-auto md:border-b-0 md:border-r">
        <div className="flex h-12 items-center px-4">
          <span className="text-[13px] font-medium tracking-tight">Summarizer</span>
        </div>

        <nav className="flex gap-1 px-3 md:flex-col" role="tablist">
          {(
            [
              ["upload", "Upload"],
              ["live", "Live"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`flex h-8 flex-1 items-center rounded-md px-2.5 text-left text-[13px] md:flex-none ${
                tab === id ? "bg-white/10 text-white" : "text-[#8a8a8a] hover:bg-white/5 hover:text-[#d6d6d6]"
              }`}
            >
              {label}
              {id === "live" && live.phase !== "idle" && (
                <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[#3dd68c]" />
              )}
            </button>
          ))}
        </nav>

        <div className="px-4 py-4 md:mt-2">
          <LanguageSelector value={selection} disabled={controlsLocked} onChange={setSelection} />
          {languageIssue && <p className="mt-2 text-[12px] text-[#e3c48a]">{languageIssue}</p>}
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-white/10 px-4">
          <div className="min-w-0">
            <p className="truncate text-[13px] text-[#ececec]">{tab === "upload" ? "Upload" : "Live"}</p>
            <p className="truncate text-[12px] text-[#6f6f6f]">
              {tab === "upload"
                ? audioFile
                  ? audioFile.name
                  : "Add a recording"
                : live.statusText}
            </p>
          </div>
          {tab === "upload" ? (
            <button
              type="button"
              onClick={transcribe}
              disabled={!audioFile || upload.isProcessing || Boolean(languageIssue) || live.phase !== "idle"}
              className="h-8 shrink-0 rounded-md bg-white px-3 text-[13px] font-medium text-black hover:bg-[#e7e7e7] disabled:cursor-not-allowed disabled:bg-white/15 disabled:text-white/35"
            >
              {upload.isProcessing ? "Working" : "Transcribe"}
            </button>
          ) : (
            <LiveActions
              phase={live.phase}
              disabled={upload.isProcessing || Boolean(languageIssue)}
              onStart={() => {
                setLiveSummary(null);
                void live.start();
              }}
              onPause={live.pause}
              onResume={live.resume}
              onStop={live.stop}
            />
          )}
        </header>

        {upload.error && tab === "upload" && (
          <p className="border-b border-white/10 px-4 py-2 text-[13px] text-[#f0a8a8]">{upload.error}</p>
        )}
        {live.error && tab === "live" && (
          <p className="border-b border-white/10 px-4 py-2 text-[13px] text-[#f0a8a8]">{live.error}</p>
        )}
        {tab === "upload" && live.phase !== "idle" && (
          <p className="border-b border-white/10 px-4 py-2 text-[12px] text-[#e3c48a]">
            Live transcription is still running.
          </p>
        )}

        {uploadRunning && upload.job ? (
          <div className="flex flex-1 items-center justify-center px-8 py-16">
            <PipelineStatus status={upload.job.status} progress={upload.job.progress} fileName={audioFile?.name} />
          </div>
        ) : hasDocument ? (
          <div className="grid min-h-[70vh] flex-1 overflow-hidden lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_320px]">
            <TranscriptViewer
              segments={activeSegments}
              partial={showLiveResults ? live.partial : null}
              autoScroll={showLiveResults && (live.phase === "recording" || live.phase === "stopping")}
            />
            <SummaryStudio
              segments={showLiveResults && live.partial ? [...live.segments, live.partial] : activeSegments}
              jobId={showUploadResults ? upload.job?.job_id : null}
              summary={activeSummary}
              summaryLanguage={summaryLanguage}
              summaryStyle={summaryStyle}
              onSummaryLanguage={setSummaryLanguage}
              onSummaryStyle={setSummaryStyle}
              onSummary={tab === "live" ? setLiveSummary : setUploadSummary}
            />
          </div>
        ) : (
          <div className="flex flex-1 items-start px-8 py-14 md:px-16">
            {tab === "upload" ? (
              <div className="w-full max-w-[480px]">
                <h1 className="text-[22px] font-medium tracking-tight text-white">Transcribe a recording</h1>
                <p className="mt-2 text-[13px] leading-6 text-[#8a8a8a]">
                  Speakers and text come back first. Ask for a summary after, in whatever language you want to read it.
                </p>
                <div className="mt-8">
                  <AudioUploader
                    audioFile={audioFile}
                    disabled={upload.isProcessing}
                    onFileSelect={(file) => {
                      upload.setError(null);
                      setAudioFile(file);
                    }}
                    onFileClear={() => setAudioFile(null)}
                    onValidationError={upload.setError}
                  />
                </div>
              </div>
            ) : (
              <div className="w-full max-w-[480px]">
                <p className="font-mono text-[40px] font-medium tracking-tight text-white">{formatElapsed(live.elapsedMs)}</p>
                <p className="mt-2 text-[13px] text-[#8a8a8a]">{live.statusText}</p>
                <div className="mt-8 max-w-[280px]">
                  <Waveform levels={live.levels} active={live.phase === "recording"} />
                </div>
              </div>
            )}
          </div>
        )}

        {tab === "live" && hasDocument && (
          <div className="flex items-center gap-4 border-t border-white/10 px-4 py-2">
            <span className="font-mono text-[13px] text-[#d4d4d4]">{formatElapsed(live.elapsedMs)}</span>
            <div className="min-w-0 flex-1">
              <Waveform levels={live.levels} active={live.phase === "recording"} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function LiveActions({
  phase,
  disabled,
  onStart,
  onPause,
  onResume,
  onStop,
}: {
  phase: "idle" | "connecting" | "recording" | "paused" | "stopping";
  disabled: boolean;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
}) {
  if (phase === "idle" || phase === "connecting") {
    return (
      <button
        type="button"
        onClick={onStart}
        disabled={phase === "connecting" || disabled}
        className="inline-flex h-8 items-center gap-1.5 rounded-md bg-white px-3 text-[13px] font-medium text-black hover:bg-[#e7e7e7] disabled:bg-white/15 disabled:text-white/35"
      >
        <Mic className="h-3.5 w-3.5" />
        {phase === "connecting" ? "Connecting" : "Start"}
      </button>
    );
  }

  return (
    <div className="flex items-center gap-1.5">
      {phase === "paused" ? (
        <button
          type="button"
          onClick={onResume}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/10 px-3 text-[13px] text-[#ececec] hover:bg-white/5"
        >
          <Play className="h-3.5 w-3.5" />
          Resume
        </button>
      ) : (
        <button
          type="button"
          onClick={onPause}
          disabled={phase === "stopping"}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/10 px-3 text-[13px] text-[#ececec] hover:bg-white/5 disabled:opacity-40"
        >
          <Pause className="h-3.5 w-3.5" />
          Pause
        </button>
      )}
      <button
        type="button"
        onClick={onStop}
        disabled={phase === "stopping"}
        className="inline-flex h-8 items-center gap-1.5 rounded-md bg-white px-3 text-[13px] font-medium text-black disabled:opacity-40"
      >
        <Square className="h-3.5 w-3.5" />
        {phase === "stopping" ? "Stopping" : "Stop"}
      </button>
    </div>
  );
}
