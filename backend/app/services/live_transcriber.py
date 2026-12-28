"""Near-real-time transcription over a growing PCM or WebM buffer."""

import asyncio
from typing import Optional

import numpy as np

from app.models.languages import DecodeConfig
from app.services.live_polisher import polish_live_utterance
from app.services.model_registry import (
    choose_language,
    get_faster_whisper_model,
    inference_lock,
)
from app.services.speaker_tracker import OnlineSpeakerTracker

SAMPLE_RATE = 16000
MIN_NEW_SAMPLES = 3 * SAMPLE_RATE
HOLD_SAMPLES = int(1.2 * SAMPLE_RATE)
OVERLAP_SAMPLES = 2 * SAMPLE_RATE
MAX_WINDOW_SAMPLES = 25 * SAMPLE_RATE
TRIM_AFTER_SAMPLES = 35 * SAMPLE_RATE

_HALLUCINATIONS = (
    "thanks for watching",
    "thank you for watching",
    "thanks for listening",
    "please subscribe",
    "subtitles by the amara.org community",
    "subtitles by",
)


def is_hallucination(text: str) -> bool:
    normalized = text.strip().lower().strip(" .!?,")
    return any(normalized == phrase or normalized.startswith(phrase) for phrase in _HALLUCINATIONS)


def decode_webm_to_int16(data: bytes) -> np.ndarray:
    """Decode a concatenated MediaRecorder WebM/Opus buffer to 16 kHz mono PCM."""
    import tempfile
    import wave
    from pathlib import Path

    import ffmpeg

    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "live.webm"
        dst = Path(tmp) / "live.wav"
        src.write_bytes(data)
        try:
            (
                ffmpeg.input(str(src))
                .output(str(dst), ar=SAMPLE_RATE, ac=1, acodec="pcm_s16le")
                .overwrite_output()
                .run(quiet=True)
            )
        except ffmpeg.Error as exc:
            raise RuntimeError("Could not decode WebM audio. Send 16 kHz PCM or check that ffmpeg is installed.") from exc

        with wave.open(str(dst), "rb") as handle:
            frames = handle.readframes(handle.getnframes())
            channels = handle.getnchannels()
            width = handle.getsampwidth()

    if width != 2:
        raise RuntimeError("Unexpected decoded sample width.")

    pcm = np.frombuffer(frames, dtype="<i2")
    if channels > 1:
        pcm = pcm.reshape(-1, channels)[:, 0]
    return np.ascontiguousarray(pcm.copy())


def transcribe_window(
    audio: np.ndarray,
    decode: DecodeConfig,
    rolling_prompt: Optional[str] = None,
) -> list[dict]:
    """Run faster-whisper on one float32 window. Must be called with no other GPU work."""
    if audio.size < int(0.3 * SAMPLE_RATE):
        return []

    prompt_parts = [part for part in (decode.initial_prompt, rolling_prompt) if part and part.strip()]
    effective_prompt = " ".join(prompt_parts).strip() if prompt_parts else None

    with inference_lock:
        model = get_faster_whisper_model()
        language: Optional[str] = decode.language
        multilingual = False
        if decode.mode == "multi":
            if decode.languages:
                language = choose_language(model, audio, decode.languages)
            else:
                language = None
                multilingual = True

        kwargs = {
            "language": language,
            "task": "transcribe",
            "vad_filter": True,
            "vad_parameters": {"min_silence_duration_ms": 500, "speech_pad_ms": 200},
            "beam_size": 2,
            "best_of": 2,
            "condition_on_previous_text": False,
            "without_timestamps": False,
            "temperature": 0.0,
            "initial_prompt": effective_prompt,
            "multilingual": multilingual,
        }
        segments_iter, info = _call_transcribe(model, audio, kwargs)
        fallback_lang = (language or getattr(info, "language", None) or "un").upper()
        results: list[dict] = []
        for segment in segments_iter:
            text = (segment.text or "").strip()
            if not text or is_hallucination(text):
                continue
            no_speech = float(getattr(segment, "no_speech_prob", 0.0) or 0.0)
            avg_logprob = float(getattr(segment, "avg_logprob", 0.0) or 0.0)
            if no_speech > 0.7:
                continue
            if avg_logprob < -1.65:
                continue
            seg_lang = getattr(segment, "language", None) or fallback_lang
            results.append(
                {
                    "start": float(segment.start),
                    "end": float(segment.end or segment.start),
                    "text": text,
                    "language": str(seg_lang).upper(),
                }
            )
        return results


def _call_transcribe(model, audio: np.ndarray, kwargs: dict):
    attempts = [
        kwargs,
        {key: value for key, value in kwargs.items() if key not in {"multilingual", "vad_parameters", "best_of"}},
        {
            "language": kwargs.get("language"),
            "vad_filter": True,
            "beam_size": 1,
            "initial_prompt": kwargs.get("initial_prompt"),
        },
    ]
    last_error: Optional[TypeError] = None
    for attempt in attempts:
        try:
            return model.transcribe(audio, **attempt)
        except TypeError as exc:
            last_error = exc
    if last_error:
        raise last_error
    raise RuntimeError("faster-whisper transcribe failed.")


class LiveSession:
    """Accumulates browser audio and publishes partial plus final segments."""

    def __init__(
        self,
        decode: DecodeConfig,
        audio_format: str = "pcm",
        enable_diarization: bool = True,
        enable_cleanup: bool = True,
    ) -> None:
        self.decode = decode
        self.audio_format = "webm" if audio_format == "webm" else "pcm"
        self.enable_diarization = bool(enable_diarization)
        self.enable_cleanup = bool(enable_cleanup)
        self.speaker_tracker = OnlineSpeakerTracker()
        self.paused = False
        self.sample_count = 0
        self.processed_until = 0
        self.timeline_offset = 0
        self.emitted_until = 0.0
        self._pcm_chunks: list[bytes] = []
        self._webm = bytearray()
        self._decoded_pcm: Optional[np.ndarray] = None
        self._decoded_marker = -1
        self._seq = 0
        self._recent_context = ""
        self._partial_open = False
        self._model_announced = False
        self._busy = False
        self._transcribe_task: Optional[asyncio.Task] = None
        self._cleanup_tasks: set[asyncio.Task] = set()

    def apply_config(
        self,
        decode: DecodeConfig,
        audio_format: Optional[str] = None,
        enable_diarization: Optional[bool] = None,
        enable_cleanup: Optional[bool] = None,
    ) -> None:
        self.decode = decode
        if audio_format and self.sample_count == 0 and not self._webm:
            self.audio_format = "webm" if audio_format == "webm" else "pcm"
        if enable_diarization is not None:
            enabled = bool(enable_diarization)
            if enabled and not self.enable_diarization:
                self.speaker_tracker.reset()
            self.enable_diarization = enabled
        if enable_cleanup is not None:
            self.enable_cleanup = bool(enable_cleanup)

    def cancel_cleanup(self) -> None:
        if self._transcribe_task is not None and not self._transcribe_task.done():
            self._transcribe_task.cancel()
        self._transcribe_task = None
        for task in list(self._cleanup_tasks):
            task.cancel()
        self._cleanup_tasks.clear()

    async def _send_json(self, websocket, payload: dict) -> bool:
        try:
            await websocket.send_json(payload)
            return True
        except Exception:
            return False

    def schedule_transcribe(self, websocket) -> None:
        """Launch background transcription without blocking the WebSocket receive loop."""
        if self.paused:
            return
        if self._transcribe_task is not None and not self._transcribe_task.done():
            return
        if self.audio_format == "pcm" and (self.sample_count - self.processed_until) < MIN_NEW_SAMPLES:
            return
        if self.audio_format == "webm" and (
            len(self._webm) < 1024 or len(self._webm) == self._decoded_marker
        ):
            return
        self._transcribe_task = asyncio.create_task(self.maybe_transcribe(websocket))

    def append_audio(self, data: bytes) -> None:
        if not data:
            return
        if self.audio_format == "webm":
            self._webm.extend(data)
            return
        if len(data) % 2 == 1:
            data = data[:-1]
        if not data:
            return
        self._pcm_chunks.append(data)
        self.sample_count += len(data) // 2

    async def maybe_transcribe(self, websocket, force: bool = False) -> None:
        if self._busy:
            return
        if self.paused and not force:
            return
        self._busy = True
        try:
            while True:
                if self.paused and not force:
                    break
                before = self.processed_until
                before_webm = self._decoded_marker
                await self._transcribe_once(websocket, force=force)
                if force or self.paused:
                    break
                if self.audio_format == "pcm":
                    if (self.sample_count - self.processed_until) < MIN_NEW_SAMPLES:
                        break
                    if self.processed_until <= before:
                        break
                else:
                    if len(self._webm) == self._decoded_marker or self._decoded_marker == before_webm:
                        break
        finally:
            self._busy = False

    async def flush(self, websocket) -> None:
        if self._transcribe_task is not None and not self._transcribe_task.done():
            try:
                await self._transcribe_task
            except asyncio.CancelledError:
                pass
            except Exception as exc:
                await self._send_json(websocket, {"type": "error", "message": f"Live transcription failed: {exc}"})

        for _ in range(80):
            remaining = self.sample_count - self.processed_until
            if remaining < int(0.3 * SAMPLE_RATE):
                break
            before = self.processed_until
            await self._transcribe_once(websocket, force=True)
            if self.processed_until <= before:
                break
        if self._partial_open:
            await self._send_json(websocket, {"type": "partial_clear"})
            self._partial_open = False
        if self._cleanup_tasks:
            await asyncio.wait(list(self._cleanup_tasks), timeout=4.5)

    async def _transcribe_once(self, websocket, force: bool) -> None:
        await self._decode_webm_if_needed(websocket)
        new_samples = self.sample_count - self.processed_until
        if not force and new_samples < MIN_NEW_SAMPLES:
            return

        start = max(0, self.processed_until - OVERLAP_SAMPLES)
        behind = (self.sample_count - start) > MAX_WINDOW_SAMPLES
        if behind:
            window_end = min(self.sample_count, start + MAX_WINDOW_SAMPLES)
            commit_sample = window_end
        else:
            window_end = self.sample_count
            commit_sample = self.sample_count if force else max(self.processed_until, self.sample_count - HOLD_SAMPLES)

        if window_end - start < int(0.35 * SAMPLE_RATE):
            return

        audio = self._audio_slice(start, window_end)
        if audio.size < int(0.3 * SAMPLE_RATE):
            return

        if not self._model_announced:
            await self._send_json(websocket, {"type": "status", "state": "loading_model"})

        loop = asyncio.get_running_loop()
        rolling_prompt = self._recent_context[-160:].strip() or None
        try:
            segments = await loop.run_in_executor(
                None, transcribe_window, audio, self.decode, rolling_prompt
            )
        except Exception as exc:
            await self._send_json(websocket, {"type": "error", "message": f"Live transcription failed: {exc}"})
            return

        if not self._model_announced:
            self._model_announced = True
            await self._send_json(websocket, {"type": "status", "state": "listening"})

        base = (self.timeline_offset + start) / SAMPLE_RATE
        commit_time = (self.timeline_offset + commit_sample) / SAMPLE_RATE
        await self._publish(websocket, segments, audio, base, commit_time, force)
        self._trim_pcm()

    async def _decode_webm_if_needed(self, websocket) -> None:
        if self.audio_format != "webm":
            return
        if len(self._webm) < 1024 or len(self._webm) == self._decoded_marker:
            return
        if not self._model_announced:
            await self._send_json(websocket, {"type": "status", "state": "loading_model"})
        snapshot = bytes(self._webm)
        loop = asyncio.get_running_loop()
        try:
            decoded = await loop.run_in_executor(None, decode_webm_to_int16, snapshot)
        except Exception as exc:
            await self._send_json(websocket, {"type": "error", "message": f"Live audio decode failed: {exc}"})
            return
        self._decoded_pcm = decoded
        self.sample_count = int(decoded.shape[0])
        self._decoded_marker = len(snapshot)
        self.timeline_offset = 0

    def _identify_speakers(self, slices: list[np.ndarray]) -> list[str]:
        return [self.speaker_tracker.identify(audio_slice, SAMPLE_RATE) for audio_slice in slices]

    async def _publish(
        self,
        websocket,
        segments: list[dict],
        audio: np.ndarray,
        base: float,
        commit_time: float,
        force: bool,
    ) -> None:
        finals: list[dict] = []
        partial: Optional[dict] = None
        for segment in segments:
            abs_start = base + float(segment["start"])
            abs_end = base + float(segment["end"])
            if abs_end <= self.emitted_until + 0.08:
                continue
            item = {
                "start": round(abs_start, 2),
                "end": round(max(abs_start, abs_end), 2),
                "text": segment["text"],
                "language": segment["language"],
            }
            if force or abs_end <= commit_time - 0.05:
                finals.append(item)
            else:
                partial = item

        if finals:
            if self.enable_diarization:
                slices: list[np.ndarray] = []
                for item in finals:
                    rel_start = max(0.0, item["start"] - base)
                    rel_end = max(rel_start, item["end"] - base)
                    s0 = max(0, int(round(rel_start * SAMPLE_RATE)))
                    s1 = min(int(audio.shape[0]), int(round(rel_end * SAMPLE_RATE)))
                    slices.append(np.ascontiguousarray(audio[s0:s1]))
                loop = asyncio.get_running_loop()
                speakers = await loop.run_in_executor(None, self._identify_speakers, slices)
                for item, speaker in zip(finals, speakers):
                    item["speaker"] = speaker
            else:
                for item in finals:
                    item["speaker"] = "SPEAKER_00"

        for item in finals:
            self._seq += 1
            segment_id = f"live-seg-{self._seq}"
            payload = self._payload(item, segment_id)
            sent = await self._send_json(
                websocket,
                {
                    "type": "segment_final",
                    "segment_id": segment_id,
                    "speaker": payload["speaker"],
                    "language": payload["language"],
                    "start": payload["start"],
                    "end": payload["end"],
                    "text": payload["text"],
                    "polished": False,
                    "segment": payload,
                },
            )
            if sent and self.enable_cleanup:
                task = asyncio.create_task(
                    self._polish_and_emit(websocket, segment_id, item["text"], item["language"])
                )
                self._cleanup_tasks.add(task)
                task.add_done_callback(self._cleanup_tasks.discard)

            self.emitted_until = max(self.emitted_until, item["end"])
            self._recent_context = f"{self._recent_context} {item['text']}".strip()[-200:]
            local_end = int(round(item["end"] * SAMPLE_RATE)) - self.timeline_offset
            local_end = min(self.sample_count, max(0, local_end))
            self.processed_until = max(self.processed_until, local_end)

        if partial and not force:
            partial["speaker"] = self.speaker_tracker.last_speaker if self.enable_diarization else "SPEAKER_00"
            await self._send_json(websocket, {"type": "partial", "segment": self._payload(partial, "live-partial")})
            self._partial_open = True
        elif self._partial_open:
            await self._send_json(websocket, {"type": "partial_clear"})
            self._partial_open = False

        if not finals and partial is None:
            commit_local = int(round(commit_time * SAMPLE_RATE)) - self.timeline_offset
            commit_local = min(self.sample_count, max(0, commit_local))
            self.processed_until = max(self.processed_until, commit_local)
            self.emitted_until = max(self.emitted_until, commit_time)

    async def _polish_and_emit(
        self,
        websocket,
        segment_id: str,
        raw_text: str,
        language: str,
    ) -> None:
        cleaned = await polish_live_utterance(raw_text, language)
        if not cleaned or cleaned == raw_text:
            return
        try:
            await websocket.send_json(
                {
                    "type": "segment_polished",
                    "segment_id": segment_id,
                    "text": cleaned,
                    "polished": True,
                }
            )
        except Exception:
            return

    def _payload(self, item: dict, segment_id: str) -> dict:
        return {
            "id": segment_id,
            "speaker": item.get("speaker") or "SPEAKER_00",
            "language": item["language"],
            "start": item["start"],
            "end": item["end"],
            "text": item["text"],
        }

    def _audio_slice(self, start: int, end: int) -> np.ndarray:
        start = max(0, start)
        end = min(self.sample_count, end)
        if end <= start:
            return np.zeros(0, dtype=np.float32)
        if self.audio_format == "webm":
            if self._decoded_pcm is None:
                return np.zeros(0, dtype=np.float32)
            pcm = self._decoded_pcm[start:end]
            return np.ascontiguousarray(pcm.astype(np.float32) / 32768.0)

        raw = self._pcm_slice_bytes(start, end)
        if not raw:
            return np.zeros(0, dtype=np.float32)
        pcm = np.frombuffer(raw, dtype="<i2").astype(np.float32)
        pcm /= 32768.0
        return np.ascontiguousarray(pcm)

    def _pcm_slice_bytes(self, start_sample: int, end_sample: int) -> bytes:
        needed_start = start_sample * 2
        needed_end = end_sample * 2
        out = bytearray()
        cursor = 0
        for chunk in self._pcm_chunks:
            chunk_end = cursor + len(chunk)
            if chunk_end <= needed_start:
                cursor = chunk_end
                continue
            if cursor >= needed_end:
                break
            lo = max(0, needed_start - cursor)
            hi = min(len(chunk), needed_end - cursor)
            out.extend(chunk[lo:hi])
            cursor = chunk_end
        return bytes(out)

    def _trim_pcm(self) -> None:
        if self.audio_format != "pcm":
            return
        if self.processed_until < TRIM_AFTER_SAMPLES:
            return
        keep_from = max(0, self.processed_until - OVERLAP_SAMPLES)
        drop_bytes = keep_from * 2
        kept: list[bytes] = []
        cursor = 0
        for chunk in self._pcm_chunks:
            chunk_end = cursor + len(chunk)
            if chunk_end <= drop_bytes:
                cursor = chunk_end
                continue
            if cursor < drop_bytes:
                kept.append(chunk[drop_bytes - cursor :])
            else:
                kept.append(chunk)
            cursor = chunk_end
        self._pcm_chunks = kept
        self.sample_count -= keep_from
        self.processed_until -= keep_from
        self.timeline_offset += keep_from
