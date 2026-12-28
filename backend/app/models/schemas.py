from typing import List, Literal, Optional

from pydantic import BaseModel, Field, model_validator

from app.models.languages import SUMMARY_LANGUAGE_CODES, SUMMARY_STYLES


class TranscriptSegment(BaseModel):
    id: str
    speaker: str
    language: str
    start: float
    end: float
    text: str


class SummaryResult(BaseModel):
    title: str
    overview: str
    key_takeaways: List[str]
    action_items: List[str]
    speaker_highlights: List[str]


class JobStatusResponse(BaseModel):
    job_id: str
    status: str
    progress: int = 0
    error: Optional[str] = None
    segments: List[TranscriptSegment] = Field(default_factory=list)
    summary: Optional[SummaryResult] = None


class SummarizeRequest(BaseModel):
    job_id: Optional[str] = None
    segments: Optional[List[TranscriptSegment]] = None
    summary_language: str = "en"
    summary_style: Literal["executive", "study_notes", "action_focused"] = "executive"

    @model_validator(mode="after")
    def validate_request(self) -> "SummarizeRequest":
        has_segments = bool(self.segments)
        if not has_segments and not (self.job_id and self.job_id.strip()):
            raise ValueError("Provide a job_id or a non-empty segments array.")
        if self.summary_language not in SUMMARY_LANGUAGE_CODES:
            allowed = ", ".join(sorted(SUMMARY_LANGUAGE_CODES))
            raise ValueError(f"summary_language must be one of: {allowed}.")
        if self.summary_style not in SUMMARY_STYLES:
            raise ValueError("summary_style must be executive, study_notes, or action_focused.")
        return self


class SummarizeResponse(BaseModel):
    summary: SummaryResult
    job_id: Optional[str] = None


class SummaryJobStatusResponse(BaseModel):
    summary_job_id: str
    status: str
    error: Optional[str] = None
    summary: Optional[SummaryResult] = None
    job_id: Optional[str] = None
