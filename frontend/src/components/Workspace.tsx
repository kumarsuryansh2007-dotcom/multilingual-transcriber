"use client";

import { ArrowLeft, Mic, Pause, Play, Square, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AudioPlayer } from "@/components/AudioPlayer";
import { AudioUploader } from "@/components/AudioUploader";
import { LanguageSelector } from "@/components/LanguageSelector";
import { ThemeToggle } from "@/components/ThemeToggle";
import { PipelineStatus } from "@/components/PipelineStatus";
import { SummaryStudio } from "@/components/SummaryStudio";
import TranscriptViewer from "@/components/TranscriptViewer";
import { Waveform } from "@/components/Waveform";
import { useLiveTranscription } from "@/hooks/use-live-transcription";
import { useTranscriptionJob } from "@/hooks/use-transcription-job";
import { formatElapsed } from "@/lib/format";
import type { LanguageSelection, SummaryLanguage, SummaryResult, SummaryStyle } from "@/types/transcript";
import { SINGLE_LANGUAGES, defaultLanguageSelection, selectionError } from "@/types/transcript";

type Screen = "home" | "upload" | "live";

export default function Workspace() {
  const [screen, setScreen] = useState<Screen>("home");
  const [selection, setSelection] = useState<LanguageSelection>(defaultLanguageSelection);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [summaryLanguage, setSummaryLanguage] = useState<SummaryLanguage>("en");
  const [summaryStyle, setSummaryStyle] = useState<SummaryStyle>("executive");
  const [enableDiarization, setEnableDiarization] = useState(true);
  const [enableCleanup, setEnableCleanup] = useState(true);
  const [uploadSummary, setUploadSummary] = useState<SummaryResult | null>(null);
  const [liveSummary, setLiveSummary] = useState<SummaryResult | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!audioFile) {
      setAudioUrl(null);
      return;
    }
    const url = URL.createObjectURL(audioFile);
    setAudioUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [audioFile]);

  const upload = useTranscriptionJob();
  const live = useLiveTranscription(selection, { enableDiarization, enableCleanup });
  const languageIssue = selectionError(selection);
  const controlsLocked = upload.isProcessing || live.phase !== "idle";

  const uploadRunning =
    upload.job !== null && upload.job.status !== "completed" && upload.job.status !== "failed";
  const showUploadResults = upload.job?.status === "completed" && upload.job.segments.length > 0;
  const liveActive = live.phase !== "idle";
  const liveStoppedWithResults = !liveActive && live.segments.length > 0;
  const finishedUpload = upload.job?.status === "completed" || upload.job?.status === "failed";

  const seekAudio = (seconds: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, seconds);
    void el.play().catch(() => undefined);
  };

  const transcribe = () => {
    if (!audioFile || languageIssue || upload.isProcessing) return;
    setUploadSummary(null);
    void upload.start(audioFile, selection);
  };

  const startNewAudio = () => {
    if (upload.isProcessing) return;
    setAudioFile(null);
    setUploadSummary(null);
    upload.reset();
    setScreen("upload");
  };

  const startNewLive = () => {
    if (live.phase !== "idle") return;
    setLiveSummary(null);
    live.reset();
  };

  if (screen === "home") {
    return (
      <HomeScreen
        liveRunning={live.phase !== "idle"}
        onUpload={() => setScreen("upload")}
        onLive={() => setScreen("live")}
      />
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      <header className="mx-auto flex h-14 w-full max-w-[920px] items-center justify-between px-6">
        <button
          type="button"
          onClick={() => setScreen("home")}
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] text-muted hover:bg-raised hover:text-ink"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Home
        </button>
        <div className="flex items-center gap-2">
          {screen === "upload" && finishedUpload ? (
            <button
              type="button"
              onClick={startNewAudio}
              disabled={upload.isProcessing}
              className="h-8 rounded-md bg-accent px-3 text-[13px] font-medium text-accent-ink hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              New audio
            </button>
          ) : screen === "live" && liveStoppedWithResults ? (
            <LiveActions
              phase={live.phase}
              disabled={upload.isProcessing}
              onStart={startNewLive}
              onPause={live.pause}
              onResume={live.resume}
              onStop={live.stop}
            />
          ) : null}
          <ThemeToggle />
        </div>
      </header>

      {upload.error && screen === "upload" && (
        <p className="mx-auto w-full max-w-[920px] px-6 pb-2 text-center text-[13px] text-danger">{upload.error}</p>
      )}
      {live.error && screen === "live" && (
        <p className="mx-auto w-full max-w-[920px] px-6 pb-2 text-center text-[13px] text-danger">{live.error}</p>
      )}

      {screen === "upload" && uploadRunning && upload.job ? (
        <div className="mx-auto flex h-[calc(100vh-4.5rem)] w-full max-w-[1100px] flex-col px-6 pb-6">
          {audioUrl && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface px-4 py-2.5 shadow-sm shadow-black/5">
              {audioFile && (
                <span className="max-w-[220px] truncate text-[12px] font-medium text-muted">
                  {audioFile.name}
                </span>
              )}
              <div className="min-w-[240px] flex-1">
                <AudioPlayer audioUrl={audioUrl} audioRef={audioRef} onPlayStateChange={() => undefined} />
              </div>
            </div>
          )}
          <div className="flex flex-1 items-center justify-center py-12">
            <PipelineStatus status={upload.job.status} progress={upload.job.progress} fileName={audioFile?.name} />
          </div>
        </div>
      ) : screen === "upload" && showUploadResults && upload.job ? (
        <div className="mx-auto flex h-[calc(100vh-4.5rem)] w-full max-w-[1100px] flex-col gap-4 px-6 pb-6">
          {audioUrl && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface px-4 py-2.5 shadow-sm shadow-black/5">
              {audioFile && (
                <span className="max-w-[220px] truncate text-[12px] font-medium text-muted">
                  {audioFile.name}
                </span>
              )}
              <div className="min-w-[240px] flex-1">
                <AudioPlayer audioUrl={audioUrl} audioRef={audioRef} onPlayStateChange={() => undefined} />
              </div>
            </div>
          )}
          <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-6">
            <TranscriptViewer
              segments={upload.job.segments}
              onSeek={audioUrl ? seekAudio : undefined}
              onEditDialogue={upload.editDialogue}
              onRenameSpeaker={upload.renameSpeaker}
            />
            <SummaryStudio
              segments={upload.job.segments}
              jobId={upload.job.job_id}
              summary={uploadSummary}
              summaryLanguage={summaryLanguage}
              summaryStyle={summaryStyle}
              onSummaryLanguage={setSummaryLanguage}
              onSummaryStyle={setSummaryStyle}
              onSummary={setUploadSummary}
            />
          </div>
        </div>
      ) : screen === "upload" ? (
        <div className="flex flex-1 justify-center px-6 py-10">
          <div className="w-full max-w-[440px]">
            <h1 className="text-center text-[28px] font-medium tracking-tight text-ink">Upload a recording</h1>
            <p className="mt-2 text-center text-[13px] leading-6 text-muted">
              Speakers and text come back first. You can ask for a summary after.
            </p>
            <div className="mt-8 rounded-xl border border-line bg-surface p-4 shadow-sm shadow-black/5">
              <LanguageSelector value={selection} disabled={controlsLocked} onChange={setSelection} />
              {languageIssue && <p className="mt-2 text-[12px] text-warn">{languageIssue}</p>}
            </div>
            <div className="mt-4">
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
            <button
              type="button"
              onClick={transcribe}
              disabled={!audioFile || upload.isProcessing || Boolean(languageIssue) || live.phase !== "idle"}
              className="mt-4 h-10 w-full rounded-md bg-accent text-[13px] font-medium text-accent-ink hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {upload.isProcessing ? "Working" : "Transcribe"}
            </button>
          </div>
        </div>
      ) : liveActive ? (
        <div className="mx-auto flex h-[calc(100vh-4.5rem)] w-full max-w-[920px] flex-col gap-5 px-6 pb-6">
          <div className="mx-auto flex w-full max-w-[460px] flex-col items-center rounded-xl border border-line bg-surface px-6 py-5 text-center shadow-sm shadow-black/5">
            <p className="font-mono text-[32px] font-medium tracking-tight text-ink">
              {formatElapsed(live.elapsedMs)}
            </p>
            <p className="mt-1 text-[13px] text-muted">{live.statusText}</p>
            <div className="mt-4 w-full max-w-[260px]">
              <Waveform levels={live.levels} active={live.phase === "recording"} />
            </div>
            <div className="mt-4 flex justify-center">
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
            </div>
          </div>
          <div className="min-h-0 flex-1">
            <TranscriptViewer
              segments={live.segments}
              partial={live.partial}
              autoScroll
              emptyMessage="Listening… start speaking and your transcript will scroll here."
            />
          </div>
        </div>
      ) : liveStoppedWithResults ? (
        <div className="mx-auto flex h-[calc(100vh-4.5rem)] w-full max-w-[1100px] flex-col px-6 pb-6">
          <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-6">
            <TranscriptViewer
              segments={live.segments}
              partial={live.partial}
              onEditDialogue={live.editDialogue}
              onRenameSpeaker={live.renameSpeaker}
            />
            <SummaryStudio
              segments={live.segments}
              summary={liveSummary}
              summaryLanguage={summaryLanguage}
              summaryStyle={summaryStyle}
              onSummaryLanguage={setSummaryLanguage}
              onSummaryStyle={setSummaryStyle}
              onSummary={setLiveSummary}
            />
          </div>
        </div>
      ) : (
        <div className="flex flex-1 justify-center px-6 py-10">
          <div className="w-full max-w-[440px]">
            <p className="text-center font-mono text-[40px] font-medium tracking-tight text-ink">
              {formatElapsed(live.elapsedMs)}
            </p>
            <p className="mt-2 text-center text-[13px] text-muted">{live.statusText}</p>
            <div className="mx-auto mt-8 max-w-[280px]">
              <Waveform levels={live.levels} active={live.phase === "recording"} />
            </div>
            <div className="mt-8 rounded-xl border border-line bg-surface p-4 shadow-sm shadow-black/5">
              <LanguageSelector value={selection} disabled={controlsLocked} onChange={setSelection} />
              {languageIssue && <p className="mt-2 text-[12px] text-warn">{languageIssue}</p>}
              <div className="mt-4 space-y-3 border-t border-line pt-3">
                <ToggleRow
                  label="Live speaker separation"
                  hint="Tag SPEAKER_00, SPEAKER_01, etc. in real time"
                  checked={enableDiarization}
                  disabled={controlsLocked}
                  onChange={setEnableDiarization}
                />
                <ToggleRow
                  label="Live Auto-Cleanup (Wispr Mode)"
                  hint="Remove fillers and self-corrections via local Ollama"
                  checked={enableCleanup}
                  disabled={controlsLocked}
                  onChange={setEnableCleanup}
                />
              </div>
            </div>
            <div className="mt-4 flex justify-center">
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
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function HomeScreen({
  liveRunning,
  onUpload,
  onLive,
}: {
  liveRunning: boolean;
  onUpload: () => void;
  onLive: () => void;
}) {
  return (
    <main className="relative flex min-h-screen flex-col overflow-hidden bg-canvas text-ink">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,var(--line)_1px,transparent_1px),linear-gradient(to_bottom,var(--line)_1px,transparent_1px)] bg-[size:64px_64px] opacity-60 [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_72%)]"
      />
      <div aria-hidden className="pointer-events-none absolute left-1/2 top-0 h-72 w-[36rem] -translate-x-1/2 rounded-full bg-[radial-gradient(circle,rgba(92,122,184,0.22),transparent_68%)]" />

      <header className="relative flex items-center justify-between px-6 py-5">
        <div className="flex items-center gap-2.5">
          <span className="grid h-7 w-7 place-items-center rounded-md bg-accent text-[12px] font-medium text-accent-ink">S</span>
          <span className="text-[13px] font-medium">Summarizer</span>
        </div>
        <ThemeToggle />
      </header>

      <div className="relative mx-auto flex w-full max-w-[760px] flex-1 flex-col items-center justify-center px-6 pb-16">
        <p className="rounded-full border border-line bg-surface px-3 py-1 text-[12px] text-muted shadow-sm shadow-black/5">
          Runs locally · speaker labels · summary when you ask
        </p>
        <h1 className="mt-6 text-center text-[40px] font-medium tracking-tight text-ink">
          What do you want to transcribe?
        </h1>
        <p className="mt-3 max-w-[460px] text-center text-[15px] leading-6 text-muted">
          A lecture already recorded, or a conversation happening now. The transcript comes back with who said what.
        </p>

        <div className="mt-10 grid w-full gap-4 sm:grid-cols-2">
          <button
            type="button"
            onClick={onUpload}
            className="group rounded-2xl border border-line bg-surface p-4 text-left shadow-sm shadow-black/5 transition hover:-translate-y-0.5 hover:border-ink/20"
          >
            <div className="flex items-center gap-2 text-[13px] text-muted">
              <Upload className="h-3.5 w-3.5" />
              File
            </div>
            <div className="mt-4 space-y-2 rounded-xl border border-line bg-canvas px-3 py-3">
              <SampleLine speaker="S00" time="00:12" text="The second section covers the dates we agreed on." />
              <SampleLine speaker="S01" time="01:04" text="Can we keep each speaker on their own line?" />
            </div>
            <p className="mt-4 text-[15px] font-medium text-ink">Upload a recording</p>
            <p className="mt-1 text-[13px] leading-5 text-muted">A lecture, meeting, or audio file already on your computer.</p>
          </button>

          <button
            type="button"
            onClick={onLive}
            className="group rounded-2xl border border-line bg-surface p-4 text-left shadow-sm shadow-black/5 transition hover:-translate-y-0.5 hover:border-ink/20"
          >
            <div className="flex items-center justify-between text-[13px] text-muted">
              <span className="inline-flex items-center gap-2">
                <Mic className="h-3.5 w-3.5" />
                Microphone
              </span>
              <span className="inline-flex items-center gap-1.5 text-[12px]">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                {liveRunning ? "In progress" : "Ready"}
              </span>
            </div>
            <div className="mt-4 flex h-[92px] items-end justify-center gap-[3px] rounded-xl border border-line bg-canvas px-4">
              {[10, 18, 28, 16, 36, 22, 40, 14, 30, 20, 34, 12, 24, 18].map((height, index) => (
                <span key={index} className="w-[3px] rounded-full bg-ink/70" style={{ height }} />
              ))}
            </div>
            <p className="mt-4 text-[15px] font-medium text-ink">Live transcript</p>
            <p className="mt-1 text-[13px] leading-5 text-muted">
              {liveRunning ? "A session is still running. Open it to continue." : "Caption speech from the microphone as it happens."}
            </p>
          </button>
        </div>

        <ul className="mt-8 flex flex-wrap justify-center gap-1.5">
          {SINGLE_LANGUAGES.map((language) => (
            <li key={language.code} className="rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] text-muted">
              {language.label}
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-[13px] text-ink">{label}</p>
        <p className="text-[11px] leading-4 text-faint">{hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-line transition disabled:cursor-not-allowed disabled:opacity-40 ${checked ? "bg-accent" : "bg-raised"
          }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${checked ? "translate-x-4 bg-accent-ink" : "translate-x-0.5 bg-muted"
            }`}
        />
      </button>
    </div>
  );
}

function SampleLine({ speaker, time, text }: { speaker: string; time: string; text: string }) {
  return (
    <p className="flex gap-2 text-left text-[11px] leading-4">
      <span className="w-7 shrink-0 font-medium text-ink/70">{speaker}</span>
      <span className="w-9 shrink-0 font-mono text-faint">{time}</span>
      <span className="text-muted">{text}</span>
    </p>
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
        className="inline-flex h-10 items-center gap-1.5 rounded-md bg-accent px-4 text-[13px] font-medium text-accent-ink hover:opacity-90 disabled:opacity-40"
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
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-[13px] text-ink hover:bg-raised"
        >
          <Play className="h-3.5 w-3.5" />
          Resume
        </button>
      ) : (
        <button
          type="button"
          onClick={onPause}
          disabled={phase === "stopping"}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-[13px] text-ink hover:bg-raised disabled:opacity-40"
        >
          <Pause className="h-3.5 w-3.5" />
          Pause
        </button>
      )}
      <button
        type="button"
        onClick={onStop}
        disabled={phase === "stopping"}
        className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[13px] font-medium text-accent-ink disabled:opacity-40"
      >
        <Square className="h-3.5 w-3.5" />
        {phase === "stopping" ? "Stopping" : "Stop"}
      </button>
    </div>
  );
}
