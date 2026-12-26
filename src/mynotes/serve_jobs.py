"""Long `mynotes serve` methods as separate processes that survive a server restart.

Each job is `python -I -X utf8 -m mynotes.rpc_job --record R -- <cli args>`
in its own session (Unix) or Windows job object. Its stdout and stderr go to
files beside the record in `state/desktop-jobs/`, never to pipes, so a job
keeps running when the server stops. On Windows the job breaks away from the
server's own job object (the desktop supervisor allows it) into a job object
without kill-on-close: neither quitting the app nor restarting the server
ends it, and `job.cancel` still terminates its tree. The server tails the stderr file:
JSON lines with a "stage" become `job.progress`, other lines `job.output`.
After the job exits, its stdout is the result, mapped like any CLI call.

A restarted server reads the records: a job whose lock is still held is
watched again; one that ended while no server watched it is finalized from
its exit file; one that died without an exit file is INTERRUPTED, with a
hint for resuming it.
"""
from __future__ import annotations

import json
import os
import secrets
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

from . import file_lock, provider_process
from .cli_invoke import Invocation
from .serve_methods import JOB_NOT_FOUND, RpcError, cli_result, remove
from .utils import atomic_json_write

FINAL = {"COMPLETED", "FAILED", "CANCELLED", "INTERRUPTED"}
CANCEL_STEP_SECONDS = 10.0
POLL_SECONDS = 0.25
ASR_POLL_SECONDS = 2.0
STARTUP_GRACE_SECONDS = 30.0


class Job:
    def __init__(self, directory: Path, record: dict) -> None:
        self.record = record
        self.base = directory / record["id"]
        self.path = self.base.with_suffix(".json")
        self.process: subprocess.Popen | None = None
        self.windows_job = None
        self.offset = 0
        self.done = threading.Event()
        self.lock = threading.Lock()

    def sibling(self, suffix: str) -> Path:
        return self.path.with_name(self.path.name + suffix)

    @property
    def id(self) -> str:
        return self.record["id"]

    @property
    def state(self) -> str:
        return self.record["state"]

    def save(self) -> None:
        atomic_json_write(self.path, self.record)

    def try_save(self) -> None:
        """Without space or permissions, or without the workspace, the app is told all the same."""
        if not self.path.parent.is_dir():
            return  # Making it again would leave a false workspace where the student has to put back the real one.
        try:
            self.save()
        except OSError as error:
            print(f"mynotes serve: job {self.id}: record not saved: {error}", file=sys.stderr)

    def pid(self) -> int | None:
        try:
            return int(self.sibling(".pid").read_text())
        except (OSError, ValueError):
            return self.record.get("pid")

    def alive(self) -> bool:
        if self.process is not None:
            return self.process.poll() is None
        if file_lock.held(self.sibling(".lock")):
            return True
        # Not locked yet: the job takes its lock first, then writes its PID.
        starting = not self.sibling(".pid").exists() and not self.sibling(".exit").exists()
        # `abs`: with the clock set back, a job that died at once would be "starting" for hours.
        if not starting or abs(time.time() - self.record["startedAt"]) >= STARTUP_GRACE_SECONDS:
            return False
        from .process_status import probe_process
        try:
            probe_process(int(self.record.get("pid") or 0))
            return True
        except PermissionError:
            return True
        except (ProcessLookupError, OSError, ValueError):
            return False

    def exit_code(self) -> int | None:
        try:
            return int(self.sibling(".exit").read_text())
        except (OSError, ValueError):
            if self.process is not None and self.process.poll() is not None:
                return self.process.returncode
            return None

    def public(self) -> dict:
        keys = ("id", "method", "params", "state", "pid", "startedAt", "finishedAt", "exitCode", "result", "error",
                "lastProgress", "cancelRequested", "resumeHint", "stop")
        return {key: self.record.get(key) for key in keys if key in self.record}


def read_record(path: Path) -> dict | None:
    """A saved job, or None: one damaged file must not keep the server from starting."""
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return None
    if (not isinstance(record, dict) or record.get("id") != path.stem or isinstance(record.get("startedAt"), bool)
            or not isinstance(record.get("startedAt"), (int, float))
            or not all(isinstance(record.get(key), str) for key in ("state", "method"))):
        return None
    return record


class JobManager:
    def __init__(self, workspace: str, notify: Callable[[str, dict], None], *, python: str | None = None) -> None:
        self.workspace = workspace
        self.directory = Path(workspace).expanduser() / "state" / "desktop-jobs"
        self.notify = notify
        self.python = python or sys.executable
        self.jobs: dict[str, Job] = {}
        self.lock = threading.Lock()
        self.started = 0
        self.closing = threading.Event()

    # Lifecycle -----------------------------------------------------------
    def reattach(self) -> None:
        """Take in the jobs of earlier servers, and those that another window started since."""
        if not self.directory.is_dir():
            return
        for path in sorted(self.directory.glob("*.json")):
            if path.stem in self.jobs:
                continue
            record = read_record(path)
            if record is None:
                continue
            job = Job(self.directory, record)
            with self.lock:
                if self.jobs.setdefault(job.id, job) is not job:
                    continue
            if job.state in FINAL:
                job.done.set()
                continue
            stderr = job.sibling(".err")
            job.offset = stderr.stat().st_size if stderr.is_file() else 0
            self._scan_history(job)
            if job.alive():
                threading.Thread(target=self._monitor, args=(job,), name=f"job-{job.id}", daemon=True).start()
            else:
                self._finish(job)  # Ended while no server watched it.

    def close(self) -> None:
        """Stop watching; running jobs continue and are reattached later."""
        self.closing.set()

    def start(self, method: str, argv: list[str], params: dict, *, request_files: list[Path] = (),
              progress_path: Path | None = None) -> dict:
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        identifier = f"job-{secrets.token_hex(8)}"
        record = {"schemaVersion": 1, "id": identifier, "method": method, "params": params, "argv": argv,
                  "state": "RUNNING", "startedAt": time.time(), "requestFiles": [str(p) for p in request_files],
                  "progressPath": str(progress_path) if progress_path else None, "cancelRequested": False}
        job = Job(self.directory, record)
        command = [self.python, "-I", "-X", "utf8", "-m", "mynotes.rpc_job", "--record", str(job.path), "--", *argv]
        try:
            with open(job.sibling(".out"), "wb") as stdout, open(job.sibling(".err"), "wb") as stderr:
                options = dict(stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr, cwd=str(Path(self.workspace).expanduser()))
                self._spawn(job, command, options)
        except BaseException:
            remove(list(request_files))
            if job.windows_job is not None:
                job.windows_job.close()
            raise
        record["pid"] = job.process.pid
        try:
            job.save()
        except BaseException:  # Without a record nobody could follow or stop it: better not to begin.
            self._kill_tree(job)
            job.process.wait()
            remove([*request_files, *(job.sibling(suffix) for suffix in (".out", ".err", ".lock", ".pid"))])
            if job.windows_job is not None:
                job.windows_job.close()
            raise
        with self.lock:
            self.jobs[identifier] = job
            self.started += 1
        self.notify("job.started", {"jobId": identifier, "method": method, "params": params, "pid": job.process.pid})
        threading.Thread(target=self._monitor, args=(job,), name=f"job-{identifier}", daemon=True).start()
        return job.public()

    @staticmethod
    def _spawn(job: Job, command: list[str], options: dict) -> None:
        if not provider_process.WINDOWS:
            job.process = subprocess.Popen(command, start_new_session=True, **options)
            return
        # No kill-on-close: this server's exit must not end a paid run. The
        # handle stays for job.cancel, which terminates the job's whole tree.
        job.windows_job = provider_process.WindowsJob(kill_on_close=False)
        job.process = job.windows_job.start(command, breakaway=True, **options)
        if not job.windows_job.broke_away:
            print(f"mynotes serve: job {job.id}: the parent job object refuses breakaway; "
                  "this job ends when the app does", file=sys.stderr)

    # Queries -------------------------------------------------------------
    def get(self, identifier: str) -> Job:
        if identifier not in self.jobs:
            self.reattach()
        with self.lock:
            job = self.jobs.get(identifier)
        if job is None:
            raise RpcError(JOB_NOT_FOUND, f"Job not found: {identifier}")
        return job

    def list(self, *, limit: int = 50) -> list[dict]:
        self.reattach()
        with self.lock:
            jobs = list(self.jobs.values())
        # A running job is never cut off by `limit`, not even when the clock was set back after others.
        jobs.sort(key=lambda job: (job.state == "RUNNING", job.record["startedAt"]), reverse=True)
        return [job.public() for job in jobs[:limit]]

    def running(self) -> int:
        with self.lock:
            return sum(job.state == "RUNNING" for job in self.jobs.values())

    def wait(self, identifier: str, timeout: float | None = None) -> dict:
        """The job once it ends, the timeout passes or the server closes."""
        job = self.get(identifier)
        deadline = None if timeout is None else time.monotonic() + timeout
        while not job.done.is_set() and not self.closing.is_set():
            remaining = None if deadline is None else deadline - time.monotonic()
            if remaining is not None and remaining <= 0:
                break
            job.done.wait(POLL_SECONDS if remaining is None else min(remaining, POLL_SECONDS))
        return job.public()

    # Cancellation --------------------------------------------------------
    def cancel(self, identifier: str, *, force: bool = False) -> dict:
        job = self.get(identifier)
        with job.lock:
            if job.state in FINAL:
                return job.public()
            first = not job.record.get("cancelRequested")
            job.record["cancelRequested"] = True
            job.try_save()
        if first or force:
            threading.Thread(target=self._cancel_ladder, args=(job, force), daemon=True).start()
        return job.public()

    def _cancel_ladder(self, job: Job, force: bool) -> None:
        """Interrupt, wait 10 s, terminate, wait 10 s, then kill the process tree."""
        steps = () if force else (self._interrupt, self._terminate)
        for step in steps:
            if not job.alive():
                return
            step(job)
            if job.done.wait(CANCEL_STEP_SECONDS):
                return
        if job.alive():
            self._kill_tree(job)

    def _signal(self, job: Job, number: int) -> None:
        pid = job.pid()
        if pid and job.alive():
            try:
                os.kill(pid, number)
            except (ProcessLookupError, PermissionError, OSError):
                pass

    def _interrupt(self, job: Job) -> None:
        if provider_process.WINDOWS:
            job.sibling(".cancel").touch()
        else:
            self._signal(job, signal.SIGINT)

    def _terminate(self, job: Job) -> None:
        if not provider_process.WINDOWS:
            self._signal(job, signal.SIGTERM)

    def _kill_tree(self, job: Job) -> None:
        if provider_process.WINDOWS:
            if job.windows_job is not None:
                job.windows_job.terminate()  # The job object has no kill-on-close: closing it would not stop it.
            else:
                # Reattached after a restart, without the job object's handle:
                # TerminateProcess. Agent CLIs run in kill-on-close job objects
                # that this process holds, so they end with it.
                self._signal(job, signal.SIGTERM)
            return
        pid = job.pid()
        if not pid or not job.alive():
            return
        try:
            if os.getpgid(pid) == pid:  # The job leads its own session and group.
                os.killpg(pid, signal.SIGKILL)
            else:
                os.kill(pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError, OSError):
            pass

    # Monitoring ----------------------------------------------------------
    def _scan_history(self, job: Job) -> None:
        """After a restart, recover the last stage and batch ID seen so far."""
        try:
            text = job.sibling(".err").read_text(encoding="utf-8", errors="replace")
        except OSError:
            return
        for line in text.splitlines():
            self._progress_value(job, line)

    def _progress_value(self, job: Job, line: str) -> dict | None:
        try:
            value = json.loads(line)
        except ValueError:
            return None
        if not isinstance(value, dict) or not isinstance(value.get("stage"), str):
            return None
        job.record["lastProgress"] = value
        if isinstance(value.get("batch_id"), str):
            job.record["batchId"] = value["batch_id"]
        return value

    def _read_lines(self, job: Job) -> list[str]:
        path = job.sibling(".err")
        try:
            with path.open("rb") as handle:
                handle.seek(job.offset)
                data = handle.read()
        except OSError:
            return []
        end = data.rfind(b"\n")
        if end < 0:
            return []
        job.offset += end + 1
        return data[:end].decode("utf-8", errors="replace").splitlines()

    def _emit_lines(self, job: Job, lines: list[str]) -> None:
        for line in lines:
            value = self._progress_value(job, line)
            if value is not None:
                self.notify("job.progress", {"jobId": job.id, **value})
            elif line.strip():
                self.notify("job.output", {"jobId": job.id, "stream": "stderr", "text": line})

    def _asr_progress(self, job: Job, seen: dict) -> None:
        path = job.record.get("progressPath")
        if not path:
            return
        try:
            state = json.loads(Path(path).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(state, dict) or state.get("pid") not in (None, job.pid()):
            return  # Another process's attempt; not this job's progress.
        current = {"stage": "TRANSCRIBING", "phase": state.get("phase"), "status": state.get("status"),
                   "elapsedSeconds": state.get("elapsed_seconds")}
        if current != seen.get("asr"):
            seen["asr"] = current
            job.record["lastProgress"] = current
            self.notify("job.progress", {"jobId": job.id, **current})

    def _monitor(self, job: Job) -> None:
        seen: dict = {}
        last_asr = 0.0
        while not self.closing.is_set():
            self._emit_lines(job, self._read_lines(job))
            if time.monotonic() - last_asr >= ASR_POLL_SECONDS:
                last_asr = time.monotonic()
                self._asr_progress(job, seen)
            if not job.alive():
                break
            time.sleep(POLL_SECONDS)
        if self.closing.is_set():
            return
        if job.process is not None:
            job.process.wait()
        self._emit_lines(job, self._read_lines(job))
        self._finish(job)

    def _finish(self, job: Job) -> None:
        code = job.exit_code()
        stdout = self._text(job.sibling(".out"))
        stderr = self._text(job.sibling(".err"))
        with job.lock:
            record = job.record
            try:  # It may have been cancelled from another window.
                if json.loads(job.path.read_text(encoding="utf-8")).get("cancelRequested"):
                    record["cancelRequested"] = True
            except (OSError, ValueError, AttributeError):
                pass
            record.update(finishedAt=time.time(), exitCode=code)
            told = job.sibling(".exit").exists()
            if record.get("cancelRequested") and not told:  # Stopped before it could say so, or killed.
                record["state"] = "CANCELLED"
                record["error"] = {"code": -32001, "message": "Il lavoro è stato interrotto: quello che era già salvato è intatto.", "data": {"code": "JOB_INTERRUPTED"}}
            elif code is None or not told:
                record["state"] = "INTERRUPTED"  # Every job writes its exit file last: this one was killed.
                record["error"] = {"code": -32001, "message": "Il lavoro si è interrotto prima di finire: quello che era già salvato è intatto. Riprova.", "data": {"code": "JOB_INTERRUPTED"}}
            else:
                try:
                    record["result"] = cli_result(Invocation(code, stdout, stderr))
                except RpcError as error:
                    record["error"] = error.payload()
                cancelled = record.get("cancelRequested") and code != 0
                record["state"] = "COMPLETED" if code == 0 else "CANCELLED" if cancelled else "FAILED"
            if record["state"] in {"INTERRUPTED", "CANCELLED"}:
                record["resumeHint"] = self._resume_hint(job)
            stop = self._stop(record)
            if stop:
                record["stop"] = stop
                if "error" in record:
                    record["error"]["message"] = stop["message"]
            job.try_save()
        remove([Path(path) for path in record.get("requestFiles", [])])
        if job.windows_job is not None:
            job.windows_job.close()
        job.done.set()
        self.notify("job.finished", {"jobId": job.id, "state": record["state"], "exitCode": code,
                                     **{key: record[key] for key in ("result", "error", "resumeHint", "stop") if key in record}})

    @staticmethod
    def _text(path: Path) -> str:
        try:
            return path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""

    def _stop(self, record: dict) -> dict | None:
        """Why a notes job stopped and what continuing costs; also for a job that was killed and could not say it."""
        data = (record.get("result") or {}).get("data")
        if isinstance(data, dict):
            return (data.get("notes") or data).get("stop")  # `lesson.process` nests the notes run.
        batch = record.get("resumeHint", {}).get("params", {}).get("resume")
        if not batch:
            return None
        from .notes_outcome import stop
        from .workspace import Workspace
        try:
            return stop(Workspace.from_value(self.workspace), batch, "interrupted")
        except Exception:  # A damaged record must not hide that the job ended.
            return None

    def _resume_hint(self, job: Job) -> dict:
        """How to continue: notes jobs resume their saved batch; others repeat the call."""
        record = job.record
        params = dict(record.get("params") or {})
        batch = record.get("batchId") or self._batch_of(job.pid())
        if record.get("method") in {"notes.run", "lesson.process"} and batch:
            course = params.get("course") or str(params.get("lectureId", "")).upper().rsplit("-L", 1)[0]
            return {"method": "notes.run", "params": {"course": course, "resume": batch}}
        return {"method": record.get("method"), "params": params}

    def _batch_of(self, pid: int | None) -> str | None:
        if not pid:
            return None
        for path in (Path(self.workspace).expanduser() / "runs" / "_batches").glob("*/notes-run.json"):
            try:
                state = json.loads(path.read_text(encoding="utf-8"))["payload"]
            except (OSError, ValueError, KeyError, TypeError):
                continue
            if isinstance(state, dict) and state.get("pid") == pid and isinstance(state.get("batch_id"), str):
                return state["batch_id"]
        return None
