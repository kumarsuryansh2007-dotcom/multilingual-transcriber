import concurrent.futures
import gc
from pathlib import Path
from typing import List, Optional

import numpy as np

from app.core.config import settings
from app.models.languages import DecodeConfig
from app.models.schemas import TranscriptSegment
from app.services.audio_processor import normalize_to_wav_16k
from app.services.diarization import assign_speakers, diarize_waveform, fallback_diarize_segments
from app.services.job_store import job_store
from app.services.live_transcriber import is_hallucination
from app.services.model_registry import (
    choose_language,
    clear_gpu_cache,
    configure_asr_options,
    get_faster_whisper_model,
    get_whisper_model,
    has_hf_token,
    has_multi_gpu,
    inference_lock,
    reset_detected_language,
    resolve_device,
)
from app.services.transcript_store import save_transcript

SAMPLE_RATE = 16000
MULTI_TURN_MERGE_GAP_SECONDS = 1.75


def _batch_size() -> int:
    return 16 if resolve_device(settings.DEVICE).startswith("cuda") else 4


def _transcribe_slice(model, audio_slice: np.ndarray, language: Optional[str]) -> list[dict]:
    if audio_slice.size < int(0.2 * SAMPLE_RATE):
        return []
    result = model.transcribe(
        audio_slice,
        batch_size=_batch_size(),
        chunk_size=30,
        language=language,
    )
    pieces = []
    for segment in result.get("segments", []):
        text = str(segment.get("text", "")).strip()
        if not text or is_hallucination(text):
            continue
        start = float(segment.get("start", 0.0))
        end = float(segment.get("end", start))
        pieces.append({"start": start, "end": max(start, end), "text": text})
    return pieces


def _to_transcript_segments(
    raw_segments: list[dict],
    default_language: str,
    default_speaker: str = "SPEAKER_00",
) -> List[TranscriptSegment]:
    segments: List[TranscriptSegment] = []
    ordered = sorted(raw_segments, key=lambda item: float(item.get("start", 0.0)))
    for segment in ordered:
        text = str(segment.get("text", "")).strip()
        if not text or is_hallucination(text):
            continue
        start = round(float(segment.get("start", 0.0)), 2)
        end = round(float(segment.get("end", start)), 2)
        language = str(segment.get("language") or default_language or "UN").upper()
        segments.append(
            TranscriptSegment(
                id=f"seg-{len(segments) + 1}",
                speaker=str(segment.get("speaker") or default_speaker),
                language=language,
                start=start,
                end=max(start, end),
                text=text,
            )
        )
    return segments


def _diarize(audio: np.ndarray, job_id: str) -> Optional[list[dict]]:
    if not has_hf_token():
        job_store.update_status(job_id, "diarizing", progress=22)
        return None

    job_store.update_status(job_id, "diarizing", progress=15)
    turns = diarize_waveform(audio)
    clear_gpu_cache()
    return turns


def _merge_consecutive_speaker_turns(
    turns: list[dict],
    max_gap_seconds: float = MULTI_TURN_MERGE_GAP_SECONDS,
) -> list[dict]:
    """Merge consecutive turns from the same speaker separated by short gaps."""
    if not turns:
        return []
    ordered = sorted(turns, key=lambda item: (float(item["start"]), float(item["end"])))
    merged: list[dict] = []
    for turn in ordered:
        start = float(turn["start"])
        end = float(turn["end"])
        speaker = str(turn["speaker"])
        if merged and merged[-1]["speaker"] == speaker and (start - merged[-1]["end"]) <= max_gap_seconds:
            merged[-1]["end"] = max(merged[-1]["end"], end)
        else:
            merged.append({"speaker": speaker, "start": start, "end": end})
    return merged


def _run_whisper_full(audio: np.ndarray, decode: DecodeConfig) -> dict:
    model = get_whisper_model()
    configure_asr_options(model, initial_prompt=decode.initial_prompt, multilingual=False)
    return model.transcribe(
        audio,
        batch_size=_batch_size(),
        chunk_size=30,
        language=decode.language,
    )


def _transcribe_single(audio: np.ndarray, decode: DecodeConfig, job_id: str) -> List[TranscriptSegment]:
    """Full-file batched WhisperX, then map pyannote speakers onto segments."""
    if has_multi_gpu() and has_hf_token():
        job_store.update_status(job_id, "transcribing", progress=25)
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            diarize_future = pool.submit(diarize_waveform, audio)
            asr_future = pool.submit(_run_whisper_full, audio, decode)
            diarize_turns = diarize_future.result()
            result = asr_future.result()
        clear_gpu_cache()
        model = get_whisper_model()
    else:
        diarize_turns = _diarize(audio, job_id)
        job_store.update_status(job_id, "transcribing", progress=40)
        model = get_whisper_model()
        result = _run_whisper_full(audio, decode)
        clear_gpu_cache()

    detected = (decode.language or result.get("language") or "un").upper()
    raw_segments = result.get("segments", [])
    turn_speakers = {turn["speaker"] for turn in (diarize_turns or [])}
    if len(turn_speakers) > 1:
        raw_segments = assign_speakers(
            raw_segments,
            diarize_turns,
            audio,
            lambda audio_slice, language: _transcribe_slice(model, audio_slice, language or decode.language),
        )
    else:
        raw_segments = fallback_diarize_segments(raw_segments, audio)
    job_store.update_status(job_id, "transcribing", progress=92)
    return _to_transcript_segments(raw_segments, default_language=detected)


def _transcribe_multi(audio: np.ndarray, decode: DecodeConfig, job_id: str) -> List[TranscriptSegment]:
    """Diarize first, then transcribe each speaker turn so language can change."""
    turns = _diarize(audio, job_id) or []
    if turns:
        turns = _merge_consecutive_speaker_turns(turns, max_gap_seconds=MULTI_TURN_MERGE_GAP_SECONDS)
    else:
        duration = len(audio) / SAMPLE_RATE
        turns = [{"speaker": "SPEAKER_00", "start": 0.0, "end": duration}]

    job_store.update_status(job_id, "transcribing", progress=30)
    model = get_whisper_model()
    faster_model = get_faster_whisper_model()
    configure_asr_options(model, initial_prompt=decode.initial_prompt, multilingual=False)

    raw_segments: list[dict] = []
    total_turns = max(len(turns), 1)
    for idx, turn in enumerate(turns):
        start_sample = max(0, int(turn["start"] * SAMPLE_RATE))
        end_sample = min(len(audio), int(turn["end"] * SAMPLE_RATE))
        if (end_sample - start_sample) < int(0.25 * SAMPLE_RATE):
            continue

        turn_audio = np.ascontiguousarray(audio[start_sample:end_sample])
        if decode.languages:
            language = choose_language(faster_model, turn_audio, decode.languages)
        else:
            language = None
            reset_detected_language(model)

        turn_result = model.transcribe(
            turn_audio,
            batch_size=_batch_size(),
            chunk_size=30,
            language=language,
        )
        turn_lang = (language or turn_result.get("language") or "un").upper()
        for sub_seg in turn_result.get("segments", []):
            text = str(sub_seg.get("text", "")).strip()
            if not text:
                continue
            seg_start = round(turn["start"] + float(sub_seg.get("start", 0.0)), 2)
            seg_end = round(min(turn["end"], turn["start"] + float(sub_seg.get("end", 0.0))), 2)
            raw_segments.append(
                {
                    "speaker": turn["speaker"],
                    "language": turn_lang,
                    "start": seg_start,
                    "end": max(seg_start, seg_end),
                    "text": text,
                }
            )

        progress = 30 + int(((idx + 1) / total_turns) * 60)
        job_store.update_status(job_id, "transcribing", progress=progress)
        if (idx + 1) % 25 == 0:
            clear_gpu_cache()

    return _to_transcript_segments(raw_segments, default_language="UN")


def run_transcription_pipeline(job_id: str, raw_audio_path: Path, decode: DecodeConfig) -> None:
    """Normalize, diarize, and transcribe. Summarization is a separate API call."""
    wav_path = settings.UPLOAD_DIR / f"{job_id}_16k.wav"
    print(
        f"[INFO] Job {job_id} mode={decode.mode} language={decode.language or 'auto'} "
        f"allowed={','.join(decode.languages) or 'all'}"
    )

    try:
        job_store.update_status(job_id, "normalizing", progress=5)
        normalize_to_wav_16k(raw_audio_path, wav_path)

        import whisperx

        audio = whisperx.load_audio(str(wav_path))
        with inference_lock:
            try:
                if decode.is_single:
                    segments = _transcribe_single(audio, decode, job_id)
                else:
                    segments = _transcribe_multi(audio, decode, job_id)
            finally:
                clear_gpu_cache()
                gc.collect()

        save_transcript(job_id, segments, summary=None)
        job_store.set_result(job_id, segments, summary=None)
    except Exception as exc:
        job_store.update_status(job_id, "failed", error=str(exc))
    finally:
        wav_path.unlink(missing_ok=True)
        raw_audio_path.unlink(missing_ok=True)
        clear_gpu_cache()
