import gc
from pathlib import Path
from typing import List, Optional

import numpy as np

from app.core.config import settings
from app.models.languages import DecodeConfig
from app.models.schemas import TranscriptSegment
from app.services.audio_processor import normalize_to_wav_16k
from app.services.job_store import job_store
from app.services.live_transcriber import is_hallucination
from app.services.model_registry import (
    choose_language,
    clear_gpu_cache,
    configure_asr_options,
    get_diarize_model,
    get_faster_whisper_model,
    get_whisper_model,
    has_hf_token,
    inference_lock,
    reset_detected_language,
)
from app.services.transcript_store import save_transcript

SAMPLE_RATE = 16000


def _batch_size() -> int:
    return 16 if settings.DEVICE == "cuda" else 4


def _merge_speaker_turns(diarize_df, max_gap: float = 1.5) -> list[dict]:
    """Merge consecutive pyannote segments from the same speaker."""
    if diarize_df is None or len(diarize_df) == 0:
        return []

    merged: list[dict] = []
    for _, row in diarize_df.sort_values("start").iterrows():
        speaker = str(row["speaker"])
        start = float(row["start"])
        end = float(row["end"])
        if merged and merged[-1]["speaker"] == speaker and (start - merged[-1]["end"]) <= max_gap:
            merged[-1]["end"] = max(merged[-1]["end"], end)
        else:
            merged.append({"speaker": speaker, "start": start, "end": end})
    return merged


def _overlap_speakers(raw_segments: list[dict], diarize_df) -> list[dict]:
    turns = _merge_speaker_turns(diarize_df)
    mapped: list[dict] = []
    for segment in raw_segments:
        start = float(segment.get("start", 0.0))
        end = float(segment.get("end", start))
        best_speaker = "SPEAKER_00"
        best_overlap = 0.0
        for turn in turns:
            overlap = min(end, turn["end"]) - max(start, turn["start"])
            if overlap > best_overlap:
                best_overlap = overlap
                best_speaker = turn["speaker"]
        mapped.append({**segment, "speaker": best_speaker})
    return mapped


def _attach_speakers(raw_segments: list[dict], diarize_df, language: str) -> list[dict]:
    if diarize_df is None or len(diarize_df) == 0:
        return raw_segments
    try:
        import whisperx

        assigned = whisperx.assign_word_speakers(
            diarize_df,
            {"segments": raw_segments, "language": language},
        )
        segments = assigned.get("segments", [])
        if segments:
            return segments
    except Exception as exc:
        print(f"[WARN] assign_word_speakers failed, using overlap mapping: {exc}")
    return _overlap_speakers(raw_segments, diarize_df)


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


def _diarize(audio: np.ndarray, job_id: str):
    if not has_hf_token():
        job_store.update_status(job_id, "diarizing", progress=22)
        return None

    job_store.update_status(job_id, "diarizing", progress=15)
    diarize_df = get_diarize_model()(audio)
    clear_gpu_cache()
    return diarize_df


def _transcribe_single(audio: np.ndarray, decode: DecodeConfig, job_id: str) -> List[TranscriptSegment]:
    """Full-file batched WhisperX, then map pyannote speakers onto segments."""
    diarize_df = _diarize(audio, job_id)
    job_store.update_status(job_id, "transcribing", progress=40)

    model = get_whisper_model()
    configure_asr_options(model, initial_prompt=decode.initial_prompt, multilingual=False)
    result = model.transcribe(
        audio,
        batch_size=_batch_size(),
        chunk_size=30,
        language=decode.language,
    )
    clear_gpu_cache()

    detected = (decode.language or result.get("language") or "un").upper()
    raw_segments = result.get("segments", [])
    if diarize_df is not None:
        raw_segments = _attach_speakers(raw_segments, diarize_df, detected.lower())
    job_store.update_status(job_id, "transcribing", progress=92)
    return _to_transcript_segments(raw_segments, default_language=detected)


def _transcribe_multi(audio: np.ndarray, decode: DecodeConfig, job_id: str) -> List[TranscriptSegment]:
    """Diarize first, then transcribe each speaker turn so language can change."""
    diarize_df = _diarize(audio, job_id)
    turns = _merge_speaker_turns(diarize_df)
    if not turns:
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
        if (end_sample - start_sample) < int(0.4 * SAMPLE_RATE):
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
