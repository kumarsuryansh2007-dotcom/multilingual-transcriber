"""JSON transcripts on disk so summarization survives a backend restart."""

import json
import uuid
from typing import List, Optional

from fastapi import HTTPException

from app.core.config import settings
from app.models.schemas import SummaryResult, TranscriptSegment


def normalize_job_id(job_id: str) -> str:
    try:
        return str(uuid.UUID(job_id))
    except (ValueError, AttributeError, TypeError) as exc:
        raise HTTPException(status_code=400, detail="Invalid job_id.") from exc


def save_transcript(
    job_id: str,
    segments: List[TranscriptSegment],
    summary: Optional[SummaryResult] = None,
) -> None:
    safe_id = normalize_job_id(job_id)
    path = settings.OUTPUT_DIR / f"{safe_id}.json"
    payload = {
        "segments": [segment.model_dump() for segment in segments],
        "summary": summary.model_dump() if summary else None,
    }
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")


def load_transcript(job_id: str) -> Optional[dict]:
    safe_id = normalize_job_id(job_id)
    path = settings.OUTPUT_DIR / f"{safe_id}.json"
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def load_segments(job_id: str) -> List[TranscriptSegment]:
    payload = load_transcript(job_id)
    if not payload:
        return []
    return [TranscriptSegment.model_validate(item) for item in payload.get("segments", [])]


def load_summary(job_id: str) -> Optional[SummaryResult]:
    payload = load_transcript(job_id)
    if not payload or not payload.get("summary"):
        return None
    return SummaryResult.model_validate(payload["summary"])
