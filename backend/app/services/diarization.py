"""Speaker diarization tuned to keep short and overlapping speakers.

Pyannote's default clustering merges distinct voices, and a transcript segment
that spans a speaker change used to keep only the person who talked longest.
Turns are made exclusive, then mixed transcript lines are split and re-decoded.
"""

from typing import Callable, Optional

import numpy as np

SAMPLE_RATE = 16000
MERGE_GAP_SECONDS = 0.3
MIN_TURN_SECONDS = 0.2
MIN_SPEAKER_SHARE_SECONDS = 0.4


def tune_diarization_pipeline(pipeline) -> None:
    """Bias clustering toward more speakers, once, on the loaded pyannote pipeline."""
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
        # Higher distance threshold merges more voices. Scale it down so
        # people who sound similar, or who talk less, stay separate.
        clustering["threshold"] = round(max(0.35, float(threshold) * 0.72), 4)
        changed = True
    fa = clustering.get("Fa")
    if isinstance(fa, (int, float)):
        # VBx speaker attraction: higher Fa preserves minor speakers in short clips.
        clustering["Fa"] = round(min(0.5, float(fa) * 1.6), 4)
        changed = True
    fb = clustering.get("Fb")
    if isinstance(fb, (int, float)):
        # VBx speaker-birth penalty: lower Fb prevents collapsing short turns into 1 speaker.
        clustering["Fb"] = round(max(0.05, float(fb) * 0.5), 4)
        changed = True
    min_cluster = clustering.get("min_cluster_size")
    if isinstance(min_cluster, int) and min_cluster > 4:
        clustering["min_cluster_size"] = max(4, min_cluster // 2)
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


def fallback_diarize_segments(segments: list[dict], audio: np.ndarray) -> list[dict]:
    """
    Secondary speaker clustering over Whisper segments when pyannote collapses to 1 speaker
    (common on short clips with background music or brief interjections).
    """
    if len(segments) < 2:
        return segments

    from app.services.model_registry import get_speaker_embedding_model, has_hf_token
    from app.services.speaker_tracker import _trim_silence

    if not has_hf_token():
        return segments
    embedder = get_speaker_embedding_model()
    if embedder is None:
        return segments

    import torch
    from sklearn.cluster import AgglomerativeClustering

    valid_indices: list[int] = []
    embeddings: list[np.ndarray] = []
    durations: list[float] = []

    for idx, seg in enumerate(segments):
        start = float(seg.get("start", 0.0))
        end = float(seg.get("end", start))
        s0 = max(0, int(start * SAMPLE_RATE))
        s1 = min(len(audio), int(end * SAMPLE_RATE))
        if s1 - s0 < int(0.45 * SAMPLE_RATE):
            continue
        trimmed = _trim_silence(np.ascontiguousarray(audio[s0:s1], dtype=np.float32), SAMPLE_RATE)
        if trimmed.size < int(0.45 * SAMPLE_RATE):
            continue
        try:
            waveform = torch.from_numpy(trimmed).unsqueeze(0)
            raw_vec = embedder({"waveform": waveform, "sample_rate": SAMPLE_RATE})
            vec = np.asarray(raw_vec, dtype=np.float32).reshape(-1)
            norm = float(np.linalg.norm(vec))
            if np.isfinite(norm) and norm >= 1e-8:
                valid_indices.append(idx)
                embeddings.append(vec / norm)
                durations.append(trimmed.size / float(SAMPLE_RATE))
        except Exception:
            continue

    if len(embeddings) < 2:
        return segments

    emb_matrix = np.vstack(embeddings)
    raw_labels = AgglomerativeClustering(
        n_clusters=None,
        distance_threshold=0.52,
        metric="cosine",
        linkage="average",
    ).fit_predict(emb_matrix)

    unique_labels = sorted(set(int(lbl) for lbl in raw_labels))
    if len(unique_labels) <= 1:
        return segments

    # Compute cluster centroids and total durations; merge clusters that are too similar
    # or represent a single tiny outlier so monologues are not falsely split.
    clusters: dict[int, list[int]] = {lbl: [] for lbl in unique_labels}
    for pos, lbl in enumerate(raw_labels):
        clusters[int(lbl)].append(pos)

    def _centroid(positions: list[int]) -> np.ndarray:
        weights = np.array([durations[p] for p in positions], dtype=np.float32)[:, None]
        mean_vec = np.sum(emb_matrix[positions] * weights, axis=0)
        nrm = float(np.linalg.norm(mean_vec))
        return mean_vec / nrm if nrm >= 1e-8 else emb_matrix[positions[0]]

    # Iteratively merge closest pair of clusters if their centroids are similar (> 0.50).
    while len(clusters) > 1:
        keys = list(clusters.keys())
        best_pair = None
        best_sim = -1.0
        for i in range(len(keys)):
            for j in range(i + 1, len(keys)):
                sim = float(np.dot(_centroid(clusters[keys[i]]), _centroid(clusters[keys[j]])))
                if sim > best_sim:
                    best_sim = sim
                    best_pair = (keys[i], keys[j])
        if best_pair is not None and best_sim >= 0.50:
            k1, k2 = best_pair
            clusters[k1].extend(clusters.pop(k2))
        else:
            break

    if len(clusters) <= 1:
        return segments

    # Map valid segment indices to merged cluster keys, then assign short unembedded segments
    # to the nearest embedded segment's speaker.
    pos_to_cluster: dict[int, int] = {}
    for cid, positions in clusters.items():
        for p in positions:
            pos_to_cluster[p] = cid

    seg_cluster: dict[int, int] = {
        valid_indices[p]: pos_to_cluster[p] for p in range(len(valid_indices))
    }

    order: list[int] = []
    for idx in range(len(segments)):
        if idx in seg_cluster:
            cid = seg_cluster[idx]
        else:
            seg_mid = 0.5 * (float(segments[idx].get("start", 0.0)) + float(segments[idx].get("end", 0.0)))
            nearest_idx = min(
                valid_indices,
                key=lambda v_idx: abs(
                    0.5 * (float(segments[v_idx].get("start", 0.0)) + float(segments[v_idx].get("end", 0.0))) - seg_mid
                ),
            )
            cid = seg_cluster[nearest_idx]
            seg_cluster[idx] = cid
        if cid not in order:
            order.append(cid)

    label_map = {cid: f"SPEAKER_{rank:02d}" for rank, cid in enumerate(order)}
    print(f"[INFO] Fallback segment diarization found {len(label_map)} speakers")
    return [{**seg, "speaker": label_map[seg_cluster[idx]]} for idx, seg in enumerate(segments)]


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
    """Drop blips and join the same speaker across a short pause."""
    ordered = sorted(rows, key=lambda row: (float(row["start"]), float(row["end"])))
    merged: list[dict] = []
    for row in ordered:
        start = float(row["start"])
        end = float(row["end"])
        if end - start < 0.08:
            continue
        speaker = str(row["speaker"])
        if merged and merged[-1]["speaker"] == speaker and start - merged[-1]["end"] <= MERGE_GAP_SECONDS:
            merged[-1]["end"] = max(merged[-1]["end"], end)
            continue
        merged.append({"start": start, "end": end, "speaker": speaker})
    return [turn for turn in merged if turn["end"] - turn["start"] >= MIN_TURN_SECONDS]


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
