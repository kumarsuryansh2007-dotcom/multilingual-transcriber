"""Lightweight online speaker identification using cosine similarity over embeddings."""

import threading
from dataclasses import dataclass, field
from typing import Optional

import numpy as np

from app.core.config import settings
from app.services.model_registry import get_speaker_embedding_model, inference_lock

SAMPLE_RATE = 16000
MAX_EXEMPLARS_PER_SPEAKER = 16


@dataclass
class _SpeakerProfile:
    speaker_id: str
    centroid: np.ndarray
    total_weight: float
    exemplars: list[np.ndarray] = field(default_factory=list)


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
    """Assigns SPEAKER_XX labels to live speech turns with exemplar matching and hysteresis."""

    def __init__(
        self,
        threshold: Optional[float] = None,
        max_speakers: int = 8,
        min_duration_sec: float = 0.8,
        min_new_speaker_duration_sec: float = 1.2,
        continuity_bonus: float = 0.03,
        min_rms: float = 0.0025,
    ) -> None:
        self.threshold = settings.LIVE_SPEAKER_THRESHOLD if threshold is None else float(threshold)
        self.max_speakers = max(1, int(max_speakers))
        self.min_duration_sec = float(min_duration_sec)
        self.min_new_speaker_duration_sec = max(self.min_duration_sec, float(min_new_speaker_duration_sec))
        self.continuity_bonus = float(continuity_bonus)
        self.min_rms = float(min_rms)
        self._lock = threading.Lock()
        self._profiles: list[_SpeakerProfile] = []
        self._pending_embedding: Optional[np.ndarray] = None
        self._last_speaker = "SPEAKER_00"

    @property
    def last_speaker(self) -> str:
        with self._lock:
            return self._last_speaker

    def reset(self) -> None:
        """Clear tracked speaker profiles for a fresh session."""
        with self._lock:
            self._profiles.clear()
            self._pending_embedding = None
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

    def _score_profile(self, profile: _SpeakerProfile, embedding: np.ndarray) -> float:
        centroid_sim = float(np.dot(embedding, profile.centroid))
        if not profile.exemplars:
            return centroid_sim
        best_exemplar_sim = max(float(np.dot(embedding, ex)) for ex in profile.exemplars)
        return 0.7 * centroid_sim + 0.3 * best_exemplar_sim

    def _add_to_profile(self, profile: _SpeakerProfile, embedding: np.ndarray, weight: float) -> None:
        combined = profile.centroid * profile.total_weight + embedding * weight
        norm = float(np.linalg.norm(combined))
        if np.isfinite(norm) and norm >= 1e-8:
            profile.centroid = combined / norm
            profile.total_weight = min(profile.total_weight + weight, 30.0)
        profile.exemplars.append(embedding)
        if len(profile.exemplars) > MAX_EXEMPLARS_PER_SPEAKER:
            profile.exemplars.pop(0)

    def _register_new_speaker(self, embedding: np.ndarray, weight: float, best_raw_sim: float, dur: float) -> str:
        speaker_id = f"SPEAKER_{len(self._profiles):02d}"
        self._profiles.append(
            _SpeakerProfile(
                speaker_id=speaker_id,
                centroid=embedding,
                total_weight=max(0.5, weight),
                exemplars=[embedding],
            )
        )
        self._pending_embedding = None
        self._last_speaker = speaker_id
        print(
            f"[INFO] Live speaker registered {speaker_id} "
            f"(best_sim={best_raw_sim:.3f}, threshold={self.threshold:.2f}, dur={dur:.2f}s)"
        )
        return speaker_id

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
            if not self._profiles:
                speaker_id = "SPEAKER_00"
                self._profiles.append(
                    _SpeakerProfile(
                        speaker_id=speaker_id,
                        centroid=embedding,
                        total_weight=max(0.5, active_duration),
                        exemplars=[embedding],
                    )
                )
                self._last_speaker = speaker_id
                return speaker_id

            best_index = 0
            best_raw_sim = -1.0
            best_scored_sim = -1.0
            for idx, profile in enumerate(self._profiles):
                raw_sim = self._score_profile(profile, embedding)
                scored_sim = raw_sim + (self.continuity_bonus if profile.speaker_id == self._last_speaker else 0.0)
                if scored_sim > best_scored_sim:
                    best_scored_sim = scored_sim
                    best_raw_sim = raw_sim
                    best_index = idx

            if best_scored_sim >= self.threshold:
                profile = self._profiles[best_index]
                self._pending_embedding = None
                if best_raw_sim >= self.threshold and active_duration >= 1.0:
                    self._add_to_profile(profile, embedding, active_duration)
                self._last_speaker = profile.speaker_id
                return profile.speaker_id

            # Short turns (< 1.2s active speech) cannot confirm or create a new speaker.
            if active_duration < self.min_new_speaker_duration_sec or len(self._profiles) >= self.max_speakers:
                speaker_id = self._profiles[best_index].speaker_id
                self._last_speaker = speaker_id
                return speaker_id

            # Strongly distinct longer voice: switch immediately.
            strong_mismatch = best_raw_sim < (self.threshold - 0.14) and active_duration >= 1.5
            if strong_mismatch:
                return self._register_new_speaker(embedding, active_duration, best_raw_sim, active_duration)

            # Ambiguous mismatch: require 2 consecutive matching turns before creating a new speaker.
            if self._pending_embedding is not None:
                pending_sim = float(np.dot(embedding, self._pending_embedding))
                if pending_sim >= self.threshold:
                    blended = (self._pending_embedding + embedding) / 2.0
                    norm = float(np.linalg.norm(blended))
                    seed = blended / norm if np.isfinite(norm) and norm >= 1e-8 else embedding
                    return self._register_new_speaker(seed, active_duration, best_raw_sim, active_duration)

            self._pending_embedding = embedding
            return self._last_speaker
