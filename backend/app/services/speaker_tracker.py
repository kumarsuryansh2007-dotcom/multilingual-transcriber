"""Lightweight online speaker identification using cosine similarity over embeddings."""

import threading
from typing import Optional

import numpy as np

from app.core.config import settings
from app.services.model_registry import get_speaker_embedding_model, inference_lock

SAMPLE_RATE = 16000


class OnlineSpeakerTracker:
    """Assigns SPEAKER_XX labels to live speech turns using centroid cosine similarity."""

    def __init__(
        self,
        threshold: Optional[float] = None,
        max_speakers: int = 8,
        alpha: float = 0.2,
        min_duration_sec: float = 0.8,
    ) -> None:
        self.threshold = settings.LIVE_SPEAKER_THRESHOLD if threshold is None else float(threshold)
        self.max_speakers = max(1, int(max_speakers))
        self.alpha = float(alpha)
        self.min_duration_sec = float(min_duration_sec)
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

        try:
            embedding = self._extract_embedding(audio, sample_rate)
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
            best_similarity = -1.0
            for idx, (_, centroid) in enumerate(self._centroids):
                similarity = float(np.dot(embedding, centroid))
                if similarity > best_similarity:
                    best_similarity = similarity
                    best_index = idx

            if best_similarity >= self.threshold:
                speaker_id, old_centroid = self._centroids[best_index]
                updated = (1.0 - self.alpha) * old_centroid + self.alpha * embedding
                norm = float(np.linalg.norm(updated))
                if np.isfinite(norm) and norm >= 1e-8:
                    self._centroids[best_index] = (speaker_id, updated / norm)
                self._last_speaker = speaker_id
                return speaker_id

            if len(self._centroids) < self.max_speakers:
                speaker_id = f"SPEAKER_{len(self._centroids):02d}"
                self._centroids.append((speaker_id, embedding))
                self._last_speaker = speaker_id
                return speaker_id

            # Speaker cap reached: assign to closest existing centroid without drifting it.
            speaker_id = self._centroids[best_index][0]
            self._last_speaker = speaker_id
            return speaker_id
