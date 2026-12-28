"""Speaker diarization tuned to keep short and overlapping speakers.

Pyannote's default clustering merges distinct voices, and a transcript segment
that spans a speaker change used to keep only the person who talked longest.
Turns are made exclusive, then mixed transcript lines are split and re-decoded.
"""

from typing import Callable, Optional

import numpy as np

SAMPLE_RATE = 16000
MERGE_GAP_SECONDS = 0.4
MIN_TURN_SECONDS = 0.45
MIN_ISLAND_TURN_SECONDS = 0.75
MIN_SPEAKER_SHARE_SECONDS = 0.6


def tune_diarization_pipeline(pipeline) -> None:
    """Keep pyannote's clustering calibrated while trimming short silence gaps."""
    inner = _inner_pipeline(pipeline)
    if inner is None or not hasattr(inner, "parameters") or not hasattr(inner, "instantiate"):
        return

    try:
        params = inner.parameters(instantiated=True)
    except Exception as exc:
        print(f"[WARN] Could not read diarization parameters: {exc}")
        return

    if not isinstance(params, dict):
        return

    clustering = dict(params.get("clustering") or {})
    changed = False
    threshold = clustering.get("threshold")
    if isinstance(threshold, (int, float)):
        # Keep pyannote's calibrated threshold close to default so bilingual speakers
        # don't split across languages when their prosody shifts.
        clustering["threshold"] = round(float(threshold) * 0.96, 4)
        changed = True
    if clustering:
        params["clustering"] = clustering

    segmentation = dict(params.get("segmentation") or {})
    if "min_duration_off" in segmentation:
        segmentation["min_duration_off"] = 0.0
        params["segmentation"] = segmentation
        changed = True

    if not changed:
        return

    try:
        inner.instantiate(params)
        print(f"[INFO] Diarization clustering set to {clustering or 'unchanged'}")
    except Exception as exc:
        print(f"[WARN] Could not apply diarization tuning: {exc}")


def diarize_waveform(audio: np.ndarray) -> list[dict]:
    """Return exclusive speaker turns sorted by time."""
    from app.services.model_registry import get_diarize_model

    wrapper = get_diarize_model()
    inner = _inner_pipeline(wrapper)
    try:
        if inner is not None and hasattr(inner, "__call__"):
            rows = _rows_from_pipeline_output(_invoke_pyannote(inner, audio))
        else:
            rows = _rows_from_dataframe(wrapper(audio))
    except Exception as exc:
        print(f"[WARN] Direct diarization failed, using the WhisperX wrapper: {exc}")
        rows = _rows_from_dataframe(wrapper(audio))

    turns = relabel_speakers(normalize_turns(exclusive_turns(rows)))
    speakers = sorted({turn["speaker"] for turn in turns})
    print(f"[INFO] Diarization found {len(speakers)} speakers across {len(turns)} turns")
    return turns


def assign_speakers(
    segments: list[dict],
    turns: list[dict],
    audio: np.ndarray,
    transcribe_slice: Callable[[np.ndarray, Optional[str]], list[dict]],
) -> list[dict]:
    """Label each transcript line, splitting it when the speaker changes inside it."""
    if not turns:
        return segments

    assigned: list[dict] = []
    for segment in segments:
        start = float(segment.get("start", 0.0))
        end = float(segment.get("end", start))
        if end < start:
            end = start
        pieces = _overlapping_turns(start, end, turns)
        speakers = {piece["speaker"] for piece in pieces}
        language = segment.get("language")

        if len(speakers) <= 1:
            speaker = pieces[0]["speaker"] if pieces else _nearest_speaker(start, end, turns)
            assigned.append({**segment, "speaker": speaker})
            continue

        dominant = max(pieces, key=lambda piece: piece["end"] - piece["start"])
        minor_seconds = sum(piece["end"] - piece["start"] for piece in pieces if piece["speaker"] != dominant["speaker"])
        if minor_seconds < MIN_SPEAKER_SHARE_SECONDS:
            assigned.append({**segment, "speaker": dominant["speaker"]})
            continue

        split_rows: list[dict] = []
        for piece in pieces:
            if piece["end"] - piece["start"] < MIN_TURN_SECONDS:
                continue
            slice_audio = _slice_audio(audio, piece["start"], piece["end"])
            decoded = transcribe_slice(slice_audio, _language_code(language))
            for decoded_segment in decoded:
                text = str(decoded_segment.get("text", "")).strip()
                if not text:
                    continue
                rel_start = float(decoded_segment.get("start", 0.0))
                rel_end = float(decoded_segment.get("end", rel_start))
                split_rows.append(
                    {
                        "start": round(piece["start"] + rel_start, 2),
                        "end": round(min(piece["end"], piece["start"] + max(rel_start, rel_end)), 2),
                        "text": text,
                        "speaker": piece["speaker"],
                        "language": language,
                    }
                )

        if split_rows:
            assigned.extend(split_rows)
        else:
            assigned.append({**segment, "speaker": dominant["speaker"]})

    return assigned


def exclusive_turns(rows: list[dict]) -> list[dict]:
    """Give each moment to one speaker. An interruption keeps the newer voice."""
    usable = [row for row in rows if float(row["end"]) > float(row["start"])]
    if not usable:
        return []

    events: list[tuple[float, int, int]] = []
    for index, row in enumerate(usable):
        events.append((float(row["start"]), 0, index))
        events.append((float(row["end"]), 1, index))
    events.sort(key=lambda event: (event[0], event[1]))

    active: set[int] = set()
    pieces: list[dict] = []
    last_time: Optional[float] = None
    for time, kind, index in events:
        if last_time is not None and time > last_time and active:
            chosen = max(active, key=lambda item: float(usable[item]["start"]))
            pieces.append(
                {
                    "start": last_time,
                    "end": time,
                    "speaker": str(usable[chosen]["speaker"]),
                }
            )
        if kind == 0:
            active.add(index)
        else:
            active.discard(index)
        last_time = time
    return pieces


def normalize_turns(rows: list[dict]) -> list[dict]:
    """Drop blips, smooth brief flanked islands, and join same-speaker short pauses."""
    ordered = sorted(rows, key=lambda row: (float(row["start"]), float(row["end"])))
    merged: list[dict] = []
    for row in ordered:
        start = float(row["start"])
        end = float(row["end"])
        if end - start < 0.12:
            continue
        speaker = str(row["speaker"])
        if merged and merged[-1]["speaker"] == speaker and start - merged[-1]["end"] <= MERGE_GAP_SECONDS:
            merged[-1]["end"] = max(merged[-1]["end"], end)
            continue
        merged.append({"start": start, "end": end, "speaker": speaker})

    turns = [turn for turn in merged if turn["end"] - turn["start"] >= MIN_TURN_SECONDS]
    if len(turns) < 3:
        return turns

    # Absorb brief isolated flips (< 0.75s) flanked by the same speaker on both sides.
    smoothed: list[dict] = []
    for idx, turn in enumerate(turns):
        dur = turn["end"] - turn["start"]
        if (
            0 < idx < len(turns) - 1
            and dur < MIN_ISLAND_TURN_SECONDS
            and smoothed
            and smoothed[-1]["speaker"] == turns[idx + 1]["speaker"]
            and smoothed[-1]["speaker"] != turn["speaker"]
            and (turn["start"] - smoothed[-1]["end"]) <= 0.5
            and (turns[idx + 1]["start"] - turn["end"]) <= 0.5
        ):
            smoothed[-1]["end"] = max(smoothed[-1]["end"], turn["end"])
            continue
        if (
            smoothed
            and smoothed[-1]["speaker"] == turn["speaker"]
            and (turn["start"] - smoothed[-1]["end"]) <= MERGE_GAP_SECONDS
        ):
            smoothed[-1]["end"] = max(smoothed[-1]["end"], turn["end"])
        else:
            smoothed.append(dict(turn))
    return smoothed


def relabel_speakers(turns: list[dict]) -> list[dict]:
    order: list[str] = []
    for turn in turns:
        if turn["speaker"] not in order:
            order.append(turn["speaker"])
    mapping = {name: f"SPEAKER_{index:02d}" for index, name in enumerate(order)}
    return [{**turn, "speaker": mapping[turn["speaker"]]} for turn in turns]


def _inner_pipeline(wrapper):
    for attr in ("model", "pipeline"):
        inner = getattr(wrapper, attr, None)
        if inner is not None and inner is not wrapper:
            return inner
    return wrapper


def _invoke_pyannote(pipeline, audio: np.ndarray):
    import torch

    waveform = torch.from_numpy(np.ascontiguousarray(audio, dtype=np.float32)).unsqueeze(0)
    device = getattr(pipeline, "device", None)
    if device is not None:
        waveform = waveform.to(device)
    return pipeline({"waveform": waveform, "sample_rate": SAMPLE_RATE})


def _rows_from_pipeline_output(output) -> list[dict]:
    annotation = output
    exclusive = getattr(output, "exclusive_speaker_diarization", None)
    if exclusive is not None:
        annotation = exclusive
    elif getattr(output, "speaker_diarization", None) is not None:
        annotation = output.speaker_diarization

    if hasattr(annotation, "itertracks"):
        rows = []
        for turn, _, speaker in annotation.itertracks(yield_label=True):
            rows.append({"start": float(turn.start), "end": float(turn.end), "speaker": str(speaker)})
        return rows
    return _rows_from_dataframe(annotation)


def _rows_from_dataframe(frame) -> list[dict]:
    if frame is None:
        return []
    rows = []
    for _, row in frame.iterrows():
        rows.append(
            {
                "start": float(row["start"]),
                "end": float(row["end"]),
                "speaker": str(row["speaker"]),
            }
        )
    return rows


def _overlapping_turns(start: float, end: float, turns: list[dict]) -> list[dict]:
    pieces = []
    for turn in turns:
        piece_start = max(start, float(turn["start"]))
        piece_end = min(end, float(turn["end"]))
        if piece_end - piece_start >= 0.12:
            pieces.append({"start": piece_start, "end": piece_end, "speaker": turn["speaker"]})
    return pieces


def _nearest_speaker(start: float, end: float, turns: list[dict]) -> str:
    best_speaker = "SPEAKER_00"
    best_gap = 1.0
    for turn in turns:
        if turn["end"] < start:
            gap = start - turn["end"]
        elif turn["start"] > end:
            gap = turn["start"] - end
        else:
            return turn["speaker"]
        if gap < best_gap:
            best_gap = gap
            best_speaker = turn["speaker"]
    return best_speaker


def _slice_audio(audio: np.ndarray, start: float, end: float) -> np.ndarray:
    start_sample = max(0, int(start * SAMPLE_RATE))
    end_sample = min(len(audio), int(end * SAMPLE_RATE))
    if end_sample <= start_sample:
        return np.zeros(0, dtype=np.float32)
    return np.ascontiguousarray(audio[start_sample:end_sample])


def _language_code(language: Optional[str]) -> Optional[str]:
    if not language:
        return None
    code = str(language).strip().lower()
    from app.models.languages import SUPPORTED_LANGUAGES

    if code in SUPPORTED_LANGUAGES:
        return code
    return None
