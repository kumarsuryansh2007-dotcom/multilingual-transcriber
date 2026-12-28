"use client";

import { useEffect, useRef, useState } from "react";
import { buildWebSocketUrl, isLiveServerMessage, liveConfigMessage, type LiveSessionOptions } from "@/lib/api";
import { applyDialogueEdit } from "@/lib/export-transcript";
import { downsampleToPcm16, pcm16ToArrayBuffer, rmsLevel } from "@/lib/pcm";
import type { LanguageSelection, TranscriptSegment } from "@/types/transcript";

export type LivePhase = "idle" | "connecting" | "recording" | "paused" | "stopping";

const LEVEL_BARS = 28;

function supportedRecorderMime(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
  return candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? null;
}

export function useLiveTranscription(selection: LanguageSelection, options: LiveSessionOptions = {}) {
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [phase, setPhase] = useState<LivePhase>("idle");
  const [elapsedMs, setElapsedMs] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => Array.from({ length: LEVEL_BARS }, () => 0));
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [partial, setPartial] = useState<TranscriptSegment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusText, setStatusText] = useState("Microphone is idle");
  const [sessionId, setSessionId] = useState(0);

  const phaseRef = useRef<LivePhase>("idle");
  const socketRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const sendingRef = useRef(false);
  const meteringRef = useRef(false);
  const expectCloseRef = useRef(false);
  const startedAtRef = useRef(0);
  const accumulatedRef = useRef(0);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const cleanupTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    if (phase !== "recording") return;
    const timer = setInterval(() => {
      setElapsedMs(accumulatedRef.current + (Date.now() - startedAtRef.current));
    }, 200);
    return () => clearInterval(timer);
  }, [phase]);

  const teardownRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    return () => teardownRef.current();
  }, []);

  const pushLevel = (level: number) => {
    setLevels((current) => {
      const next = current.slice(1);
      next.push(level);
      return next;
    });
  };

  const stopHeartbeat = () => {
    if (heartbeatRef.current) {
      clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
    }
  };

  const clearCleanupTimers = () => {
    cleanupTimersRef.current.forEach((timer) => clearTimeout(timer));
    cleanupTimersRef.current.clear();
  };

  const releaseAudio = () => {
    sendingRef.current = false;
    meteringRef.current = false;
    processorRef.current?.disconnect();
    processorRef.current = null;
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.onstop = null;
      recorderRef.current.stop();
    }
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    void contextRef.current?.close().catch(() => undefined);
    contextRef.current = null;
    setLevels(Array.from({ length: LEVEL_BARS }, () => 0));
  };

  const teardown = () => {
    stopHeartbeat();
    clearCleanupTimers();
    releaseAudio();
    expectCloseRef.current = true;
    if (socketRef.current && socketRef.current.readyState < WebSocket.CLOSING) {
      socketRef.current.close();
    }
    socketRef.current = null;
  };
  teardownRef.current = teardown;

  const attachPcm = (stream: MediaStream, socket: WebSocket, context: AudioContext) => {
    contextRef.current = context;
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const silent = context.createGain();
    silent.gain.value = 0;
    processor.onaudioprocess = (event) => {
      const channel = event.inputBuffer.getChannelData(0);
      const level = rmsLevel(channel);
      if (sendingRef.current) pushLevel(level);
      if (!sendingRef.current || socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 2_000_000) return;
      const pcm = downsampleToPcm16(channel, context.sampleRate, 16000);
      socket.send(pcm16ToArrayBuffer(pcm));
    };
    source.connect(processor);
    processor.connect(silent);
    silent.connect(context.destination);
    processorRef.current = processor;
    void context.resume();
  };

  const attachRecorder = (stream: MediaStream, socket: WebSocket, mimeType: string, context: AudioContext) => {
    const recorder = new MediaRecorder(stream, { mimeType });
    recorderRef.current = recorder;
    recorder.ondataavailable = (event) => {
      if (!sendingRef.current || event.data.size === 0 || socket.readyState !== WebSocket.OPEN) return;
      void event.data.arrayBuffer().then((buffer) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(buffer);
      });
    };
    recorder.start(1000);
    meteringRef.current = true;
    contextRef.current = context;
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const paint = () => {
      if (!meteringRef.current) return;
      analyser.getFloatTimeDomainData(samples);
      if (sendingRef.current) pushLevel(rmsLevel(samples));
      requestAnimationFrame(paint);
    };
    requestAnimationFrame(paint);
  };

  const handleServerPayload = (raw: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isLiveServerMessage(parsed)) return;

    if ((parsed.type === "segment_final" || parsed.type === "final") && (parsed.segment || parsed.segment_id)) {
      const baseSegment: TranscriptSegment = parsed.segment ?? {
        id: parsed.segment_id || `live-seg-${Date.now()}`,
        speaker: parsed.speaker || "SPEAKER_00",
        language: parsed.language || "UN",
        start: parsed.start ?? 0,
        end: parsed.end ?? 0,
        text: parsed.text || "",
      };
      const isPolished = Boolean(parsed.polished ?? baseSegment.polished);
      const cleanupPending = Boolean(optionsRef.current.enableCleanup) && !isPolished;
      const segment: TranscriptSegment = {
        ...baseSegment,
        polished: isPolished,
        cleanupPending,
      };
      setSegments((current) => (current.some((item) => item.id === segment.id) ? current : [...current, segment]));
      setPartial(null);

      if (cleanupPending) {
        const existingTimer = cleanupTimersRef.current.get(segment.id);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          cleanupTimersRef.current.delete(segment.id);
          setSegments((current) =>
            current.map((item) => (item.id === segment.id ? { ...item, cleanupPending: false } : item))
          );
        }, 4500);
        cleanupTimersRef.current.set(segment.id, timer);
      }
      return;
    }
    if (parsed.type === "segment_polished" && parsed.segment_id) {
      const segmentId = parsed.segment_id;
      const existingTimer = cleanupTimersRef.current.get(segmentId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        cleanupTimersRef.current.delete(segmentId);
      }
      setSegments((current) =>
        current.map((item) =>
          item.id === segmentId
            ? {
              ...item,
              text: parsed.text ?? item.text,
              polished: true,
              cleanupPending: false,
            }
            : item
        )
      );
      return;
    }
    if (parsed.type === "partial" && parsed.segment) {
      setPartial(parsed.segment);
      return;
    }
    if (parsed.type === "partial_clear") {
      setPartial(null);
      return;
    }
    if (parsed.type === "status") {
      if (parsed.state === "loading_model") setStatusText("Loading the speech model on the GPU…");
      if (parsed.state === "listening" || parsed.state === "configured") setStatusText("Listening");
      if (parsed.state === "paused") setStatusText("Paused");
      return;
    }
    if (parsed.type === "error") {
      setError(parsed.message || "Live transcription failed.");
      return;
    }
    if (parsed.type === "done") {
      expectCloseRef.current = true;
      releaseAudio();
      stopHeartbeat();
      setPartial(null);
      setPhase("idle");
      setStatusText("Transcript ready");
    }
  };

  const start = async () => {
    if (phaseRef.current !== "idle") return;
    clearCleanupTimers();
    setError(null);
    setSegments([]);
    setPartial(null);
    setElapsedMs(0);
    accumulatedRef.current = 0;
    setPhase("connecting");
    setStatusText("Requesting microphone access…");
    setSessionId((current) => current + 1);

    let audioContext: AudioContext;
    try {
      audioContext = new AudioContext({ sampleRate: 16000 });
    } catch {
      audioContext = new AudioContext();
    }
    contextRef.current = audioContext;
    try {
      await audioContext.resume();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;
      const mimeType = supportedRecorderMime();
      let format: "pcm" | "webm" = "pcm";
      let useRecorder = false;
      try {
        const probe = audioContext.createScriptProcessor(4096, 1, 1);
        probe.onaudioprocess = null;
        probe.disconnect();
      } catch {
        if (!mimeType) throw new Error("This browser cannot capture PCM or WebM audio.");
        format = "webm";
        useRecorder = true;
      }

      const socket = new WebSocket(buildWebSocketUrl(selectionRef.current, format, optionsRef.current));
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;
      expectCloseRef.current = false;

      socket.onmessage = (event) => {
        if (typeof event.data === "string") handleServerPayload(event.data);
      };
      socket.onerror = () => {
        setError("Could not open the live transcription socket. Check NEXT_PUBLIC_API_URL and the tunnel.");
      };
      socket.onclose = (event) => {
        stopHeartbeat();
        releaseAudio();
        socketRef.current = null;
        if (!expectCloseRef.current && phaseRef.current !== "idle") {
          const codeHint = event.code && event.code !== 1000 && event.code !== 1005 ? ` (code ${event.code})` : "";
          setError((current) => current || `The live connection closed before the transcript finished${codeHint}.`);
        }
        setPhase("idle");
      };
      socket.onopen = () => {
        socket.send(liveConfigMessage(selectionRef.current, format, optionsRef.current));
        if (useRecorder && mimeType) attachRecorder(stream, socket, mimeType, audioContext);
        else attachPcm(stream, socket, audioContext);
        sendingRef.current = true;
        startedAtRef.current = Date.now();
        setPhase("recording");
        setStatusText("Listening");
        heartbeatRef.current = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "ping" }));
          }
        }, 10000);
      };
    } catch (err) {
      releaseAudio();
      setPhase("idle");
      const message = err instanceof Error ? err.message : "Microphone permission was denied.";
      setError(
        message.toLowerCase().includes("denied") || message.toLowerCase().includes("permission")
          ? "Microphone permission was blocked. Allow the mic for this site and try again."
          : message
      );
      setStatusText("Microphone is idle");
    }
  };

  const pause = () => {
    if (phaseRef.current !== "recording") return;
    sendingRef.current = false;
    accumulatedRef.current += Date.now() - startedAtRef.current;
    setElapsedMs(accumulatedRef.current);
    if (recorderRef.current?.state === "recording") recorderRef.current.pause();
    socketRef.current?.send(JSON.stringify({ type: "pause" }));
    setPhase("paused");
    setStatusText("Paused");
    setLevels(Array.from({ length: LEVEL_BARS }, () => 0));
  };

  const resume = () => {
    if (phaseRef.current !== "paused") return;
    sendingRef.current = true;
    startedAtRef.current = Date.now();
    if (recorderRef.current?.state === "paused") recorderRef.current.resume();
    socketRef.current?.send(JSON.stringify({ type: "resume" }));
    setPhase("recording");
    setStatusText("Listening");
  };

  const stop = () => {
    if (phaseRef.current !== "recording" && phaseRef.current !== "paused") return;
    if (phaseRef.current === "recording") {
      accumulatedRef.current += Date.now() - startedAtRef.current;
      setElapsedMs(accumulatedRef.current);
    }
    sendingRef.current = false;
    setPhase("stopping");
    setStatusText("Finishing the last words…");
    const socket = socketRef.current;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = () => {
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "stop" }));
        }
      };
      recorder.stop();
      return;
    }
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "stop" }));
    }
  };

  const reset = () => {
    if (phaseRef.current !== "idle") return;
    clearCleanupTimers();
    accumulatedRef.current = 0;
    setElapsedMs(0);
    setLevels(Array.from({ length: LEVEL_BARS }, () => 0));
    setSegments([]);
    setPartial(null);
    setError(null);
    setStatusText("Microphone is idle");
  };

  const editDialogue = (partIds: string[], newText: string) => {
    setSegments((current) => applyDialogueEdit(current, partIds, newText));
  };

  const renameSpeaker = (oldSpeaker: string, newSpeaker: string) => {
    const trimmed = newSpeaker.trim();
    if (!trimmed || trimmed === oldSpeaker) return;
    setSegments((current) =>
      current.map((seg) => (seg.speaker === oldSpeaker ? { ...seg, speaker: trimmed } : seg))
    );
  };

  return {
    phase,
    elapsedMs,
    levels,
    segments,
    partial,
    error,
    statusText,
    sessionId,
    start,
    pause,
    resume,
    stop,
    reset,
    editDialogue,
    renameSpeaker,
  };
}
