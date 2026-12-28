from threading import Lock
from typing import Dict, List, Optional

from app.models.schemas import (
    JobStatusResponse,
    SummaryJobStatusResponse,
    SummaryResult,
    TranscriptSegment,
)


class JobStore:
    def __init__(self) -> None:
        self._jobs: Dict[str, JobStatusResponse] = {}
        self._summary_jobs: Dict[str, SummaryJobStatusResponse] = {}
        self._lock = Lock()

    def create_job(self, job_id: str) -> None:
        with self._lock:
            self._jobs[job_id] = JobStatusResponse(
                job_id=job_id,
                status="queued",
                progress=0,
            )

    def update_status(
        self,
        job_id: str,
        status: str,
        error: Optional[str] = None,
        progress: Optional[int] = None,
    ) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            job.status = status
            if error is not None:
                job.error = error
            if progress is not None:
                job.progress = progress

    def set_result(
        self,
        job_id: str,
        segments: List[TranscriptSegment],
        summary: Optional[SummaryResult] = None,
    ) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            job.segments = segments
            job.summary = summary
            job.status = "completed"
            job.progress = 100

    def set_summary(self, job_id: str, summary: SummaryResult) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            job.summary = summary

    def get_job(self, job_id: str) -> Optional[JobStatusResponse]:
        with self._lock:
            return self._jobs.get(job_id)

    def create_summary_job(self, summary_job_id: str, job_id: Optional[str] = None) -> None:
        with self._lock:
            self._summary_jobs[summary_job_id] = SummaryJobStatusResponse(
                summary_job_id=summary_job_id,
                status="queued",
                job_id=job_id,
            )

    def set_summary_job_running(self, summary_job_id: str) -> None:
        with self._lock:
            job = self._summary_jobs.get(summary_job_id)
            if job:
                job.status = "running"

    def set_summary_job_result(self, summary_job_id: str, summary: SummaryResult) -> None:
        with self._lock:
            job = self._summary_jobs.get(summary_job_id)
            if job:
                job.summary = summary
                job.status = "completed"
                job.error = None

    def set_summary_job_error(self, summary_job_id: str, error: str) -> None:
        with self._lock:
            job = self._summary_jobs.get(summary_job_id)
            if job:
                job.status = "failed"
                job.error = error

    def get_summary_job(self, summary_job_id: str) -> Optional[SummaryJobStatusResponse]:
        with self._lock:
            return self._summary_jobs.get(summary_job_id)


job_store = JobStore()