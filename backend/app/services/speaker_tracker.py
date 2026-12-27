"""Lightweight online speaker identification using cosine similarity over embeddings."""

import threading
from typing import Optional

import numpy as np

from app.core.config import settings
from app.services.model_registry import get_speaker_embedding_model, inference_lock

SAMPLE_RATE = 16000


def _trim_silence(audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    """Trim leading and trailing low-energy silence to stabilize short-turn embeddings."""
    if audio.size == 0:
        return audio
    rms = float(np.sqrt(np.mean(np.square(audio))))
    if not np.isfinite(rms) or rms < 1e-4:
        return np.zeros(0, dtype=np.float32)

    frame_len = max(1, int(0.02 * sample_rate))  # 20 ms frames
    usable_len = (audio.size // frame_len) * frame_len
    if usable_len < frame_len:
        return audio

    frames = audio[:usable_len].reshape(-1, frame_len)
    frame_rms = np.sqrt(np.mean(np.square(frames), axis=1))
    gate = max(0.002, rms * 0.25)
    active = np.where(frame_rms >= gate)[0]
    if active.size == 0:
        return np.zeros(0, dtype=np.float32)

    pad_frames = 2  # 40 ms margin on either side
    start_sample = max(0, (int(active[0]) - pad_frames) * frame_len)
    end_sample = min(audio.size, (int(active[-1]) + 1 + pad_frames) * frame_len)
    return np.ascontiguousarray(audio[start_sample:end_sample], dtype=np.float32)


class OnlineSpeakerTracker:
    """Assigns SPEAKER_XX labels to live speech turns using centroid cosine similarity."""

    def __init__(
        self,
        threshold: Optional[float] = None,
        max_speakers: int = 8,
        alpha: float = 0.2,
        min_duration_sec: float = 0.8,
        min_new_speaker_duration_sec: float = 1.2,
        continuity_bonus: float = 0.05,
        min_rms: float = 0.0025,
    ) -> None:
        self.threshold = settings.LIVE_SPEAKER_THRESHOLD if threshold is None else float(threshold)
        self.max_speakers = max(1, int(max_speakers))
        self.alpha = float(alpha)
        self.min_duration_sec = float(min_duration_sec)
        self.min_new_speaker_duration_sec = max(self.min_duration_sec, float(min_new_speaker_duration_sec))
        self.continuity_bonus = float(continuity_bonus)
        self.min_rms = float(min_rms)
        self._lock = threading.Lock()
        self._centroids: list[tuple[str, np.ndarray]] = []
        self._last_speaker = "SPEAKER_00"

    @property
    def last_speaker(self) -> str:
        with self._lock:
            return self._last_speaker

    def reset(self) -> None:
        """Clear tracked speaker centroids for a fresh session."""
        with self._lock:
            self._centroids.clear()
            self._last_speaker = "SPEAKER_00"

    def _extract_embedding(self, audio: np.ndarray, sample_rate: int) -> Optional[np.ndarray]:
        embedder = get_speaker_embedding_model()
        if embedder is None:
            return None

        import torch

        waveform = torch.from_numpy(np.ascontiguousarray(audio, dtype=np.float32)).unsqueeze(0)
        with inference_lock:
            raw_vec = embedder({"waveform": waveform, "sample_rate": sample_rate})

        vec = np.asarray(raw_vec, dtype=np.float32).reshape(-1)
        norm = float(np.linalg.norm(vec))
        if not np.isfinite(norm) or norm < 1e-8:
            return None
        return vec / norm

    def identify(self, audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> str:
        """Return the SPEAKER_XX label for a 16 kHz mono float32 speech segment."""
        if audio is None or audio.size < int(self.min_duration_sec * sample_rate):
            return self.last_speaker

        trimmed = _trim_silence(audio, sample_rate)
        if trimmed.size < int(self.min_duration_sec * sample_rate):
            return self.last_speaker

        rms = float(np.sqrt(np.mean(np.square(trimmed))))
        if not np.isfinite(rms) or rms < self.min_rms:
            return self.last_speaker

        active_duration = trimmed.size / float(sample_rate)

        try:
            embedding = self._extract_embedding(trimmed, sample_rate)
        except Exception as exc:
            print(f"[WARN] Live speaker embedding failed, falling back to {self.last_speaker}: {exc}")
            return self.last_speaker

        if embedding is None:
            return self.last_speaker

        with self._lock:
            if not self._centroids:
                speaker_id = "SPEAKER_00"
                self._centroids.append((speaker_id, embedding))
                self._last_speaker = speaker_id
                return speaker_id

            best_index = 0
            best_raw_sim = -1.0
            best_scored_sim = -1.0
            for idx, (cid, centroid) in enumerate(self._centroids):
                raw_sim = float(np.dot(embedding, centroid))
                scored_sim = raw_sim + (self.continuity_bonus if cid == self._last_speaker else 0.0)
                if scored_sim > best_scored_sim:
                    best_scored_sim = scored_sim
                    best_raw_sim = raw_sim
                    best_index = idx

            if best_scored_sim >= self.threshold:
                speaker_id, old_centroid = self._centroids[best_index]
                # Only adapt the centroid on confident matches so borderline turns do not drift it.
                if best_raw_sim >= self.threshold and active_duration >= 1.0:
                    updated = (1.0 - self.alpha) * old_centroid + self.alpha * embedding
                    norm = float(np.linalg.norm(updated))
                    if np.isfinite(norm) and norm >= 1e-8:
                        self._centroids[best_index] = (speaker_id, updated / norm)
                self._last_speaker = speaker_id
                return speaker_id

            # Short turns (< 1.2s active speech) should not spawn phantom speakers.
            if active_duration < self.min_new_speaker_duration_sec:
                speaker_id = self._centroids[best_index][0]
                self._last_speaker = speaker_id
                return speaker_id

            if len(self._centroids) < self.max_speakers:
                speaker_id = f"SPEAKER_{len(self._centroids):02d}"
                self._centroids.append((speaker_id, embedding))
                self._last_speaker = speaker_id
                print(
                    f"[INFO] Live speaker registered {speaker_id} "
                    f"(best_sim={best_raw_sim:.3f}, threshold={self.threshold:.2f}, dur={active_duration:.2f}s)"
                )
                return speaker_id

            # Speaker cap reached: assign to closest existing centroid without drifting it.
            speaker_id = self._centroids[best_index][0]
            self._last_speaker = speaker_id
            return speaker_id
