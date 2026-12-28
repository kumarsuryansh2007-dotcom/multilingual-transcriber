import uuid

from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, UploadFile

from app.core.config import settings
from app.models.languages import LanguageSelectionError, resolve_decode_config
from app.models.schemas import (
    JobStatusResponse,
    SummarizeRequest,
    SummarizeResponse,
    SummaryJobStatusResponse,
    SummaryResult,
    TranscriptSegment,
)
from app.services.audio_processor import validate_audio_file
from app.services.job_store import job_store
from app.services.summarizer import summarize_transcript
from app.services.transcriber import run_transcription_pipeline
from app.services.transcript_store import load_segments, normalize_job_id, save_transcript

router = APIRouter(prefix="/api", tags=["transcription"])

MAX_UPLOAD_BYTES = 1024 * 1024 * 1024


def _segments_for_request(body: SummarizeRequest) -> tuple[list[TranscriptSegment], str | None]:
    """Prefer an explicit segment list so live transcripts can be summarized without a job."""
    if body.segments:
        segments = [segment for segment in body.segments if segment.text.strip()]
        if not segments:
            raise HTTPException(status_code=400, detail="segments did not contain any text.")
        job_id = normalize_job_id(body.job_id) if body.job_id else None
        return segments, job_id

    job_id = normalize_job_id(body.job_id or "")
    job = job_store.get_job(job_id)
    if job and job.segments:
        return list(job.segments), job_id

    saved = load_segments(job_id)
    if saved:
        return saved, job_id

    raise HTTPException(status_code=404, detail="Job not found or it has no transcript yet.")


@router.post("/transcribe")
async def create_transcription_job(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    language: str = Form("auto"),
    mode: str = Form(""),
    languages: str = Form(""),
    summary_language: str = Form(""),
):
    """Queue transcription only. Summaries are requested from POST /api/summarize."""
    _ = summary_language  # Accepted so older clients keep working. Summarization is on demand.
    try:
        decode = resolve_decode_config(mode=mode, language=language, languages=languages)
    except LanguageSelectionError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    ext = validate_audio_file(file.filename or "", file.content_type or "")
    job_id = str(uuid.uuid4())
    raw_path = settings.UPLOAD_DIR / f"{job_id}{ext}"

    with raw_path.open("wb") as buffer:
        while chunk := await file.read(1024 * 1024):
            buffer.write(chunk)

    size = raw_path.stat().st_size
    if size == 0:
        raw_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="The uploaded audio file is empty.")
    if size > MAX_UPLOAD_BYTES:
        raw_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Audio files must be 1 GB or smaller.")

    job_store.create_job(job_id)
    background_tasks.add_task(run_transcription_pipeline, job_id, raw_path, decode)
    return {"job_id": job_id, "status": "queued"}


@router.get("/jobs/{job_id}", response_model=JobStatusResponse)
async def get_job_status(job_id: str):
    safe_id = normalize_job_id(job_id)
    job = job_store.get_job(safe_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


def _persist_summary(
    job_id: str | None,
    has_explicit_segments: bool,
    segments: list[TranscriptSegment],
    summary: SummaryResult,
) -> None:
    if not job_id:
        return
    job_store.set_summary(job_id, summary)
    existing = job_store.get_job(job_id)
    if has_explicit_segments:
        stored_segments = segments
    elif existing and existing.segments:
        stored_segments = list(existing.segments)
    else:
        stored_segments = segments
    save_transcript(job_id, stored_segments, summary)


def _run_summary_job(
    summary_job_id: str,
    segments: list[TranscriptSegment],
    job_id: str | None,
    has_explicit_segments: bool,
    summary_language: str,
    summary_style: str,
) -> None:
    job_store.set_summary_job_running(summary_job_id)
    try:
        summary = summarize_transcript(segments, summary_language, summary_style)
        if summary is None:
            job_store.set_summary_job_error(summary_job_id, "Nothing to summarize.")
            return
        _persist_summary(job_id, has_explicit_segments, segments, summary)
        job_store.set_summary_job_result(summary_job_id, summary)
    except Exception as exc:
        job_store.set_summary_job_error(summary_job_id, str(exc))


@router.post("/summarize/jobs")
async def create_summary_job(background_tasks: BackgroundTasks, body: SummarizeRequest):
    segments, job_id = _segments_for_request(body)
    summary_job_id = str(uuid.uuid4())
    job_store.create_summary_job(summary_job_id, job_id=job_id)
    background_tasks.add_task(
        _run_summary_job,
        summary_job_id,
        segments,
        job_id,
        body.segments is not None,
        body.summary_language,
        body.summary_style,
    )
    return {"summary_job_id": summary_job_id, "status": "queued"}


@router.get("/summarize/jobs/{summary_job_id}", response_model=SummaryJobStatusResponse)
async def get_summary_job_status(summary_job_id: str):
    safe_id = normalize_job_id(summary_job_id)
    job = job_store.get_summary_job(safe_id)
    if not job:
        raise HTTPException(status_code=404, detail="Summary job not found")
    return job


@router.post("/summarize", response_model=SummarizeResponse)
async def create_summary(body: SummarizeRequest):
    import asyncio

    segments, job_id = _segments_for_request(body)
    loop = asyncio.get_running_loop()
    try:
        summary = await loop.run_in_executor(
            None,
            lambda: summarize_transcript(segments, body.summary_language, body.summary_style),
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    if summary is None:
        raise HTTPException(status_code=400, detail="Nothing to summarize.")

    _persist_summary(job_id, body.segments is not None, segments, summary)
    return SummarizeResponse(summary=summary, job_id=job_id)
