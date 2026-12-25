using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Win32;

namespace MyNotes.Capture;

internal sealed class Worker : IDisposable
{
    private readonly string workspace;
    private readonly string captureHome;
    private readonly string stateDirectory;
    private readonly string configPath;
    private readonly string schedulePath;
    private readonly string requestDirectory;
    private readonly string responseDirectory;
    private readonly string sessionDirectory;
    private readonly FileStream instance;
    private readonly Dictionary<string, CaptureSession> sessions = new(StringComparer.Ordinal);
    private readonly Dictionary<string, (CaptureSession Session, Task<double> Task, Action<bool>? Done)> exports = new(StringComparer.Ordinal);
    // A microphone lost or busy for a moment must not cost the rest of the lesson.
    private readonly Dictionary<string, DateTimeOffset> retryAt = new(StringComparer.Ordinal);
    // Started by hand, so in no calendar, and waiting for its microphone.
    private Lesson? waiting;
    private readonly HashSet<string> automaticRecoveryAttempted = new(StringComparer.Ordinal);
    private readonly HashSet<string> notSaved = new(StringComparer.Ordinal);
    private DateTimeOffset nextRecovery;
    private const string DiskFull = "The disk is full: free some space. The recording is safe, and is saved by itself when there is room.";
    private readonly Dictionary<string, string> blocked = new(StringComparer.Ordinal);
    private CaptureConfig config;
    private Schedule schedule;
    private CaptureSession? current;
    private MicrophoneRecording? recorder;
    private StayAwake? awake;
    private FileStream? updateLease;
    private Process? calendarSync;
    private DateTimeOffset nextSync;
    private DateTimeOffset nextStatus;
    private string title = "Capture";
    private string detail = "";
    private string permission = MicrophoneRecording.Permission();
    private volatile bool suspended;
    private int interrupted;

    internal Worker(string workspace, string captureHome)
    {
        this.workspace = workspace;
        this.captureHome = captureHome;
        stateDirectory = Path.Combine(workspace, "state", "capture");
        configPath = Path.Combine(workspace, "config", "capture.json");
        schedulePath = Path.Combine(stateDirectory, "schedule.json");
        requestDirectory = Path.Combine(stateDirectory, "requests");
        responseDirectory = Path.Combine(stateDirectory, "responses");
        sessionDirectory = Path.Combine(stateDirectory, "sessions");
        config = CaptureJson.Read<CaptureConfig>(configPath);
        schedule = CaptureJson.Read<Schedule>(schedulePath);
        ValidateState(config, schedule);
        RebuildBlockedEvents(config, schedule);
        instance = CaptureLease.Acquire(Path.Combine(captureHome, "app.lock"));
        try
        {
            foreach (var directory in new[] { requestDirectory, responseDirectory, sessionDirectory })
                Directory.CreateDirectory(directory);
            LoadSessions();
        }
        catch
        {
            instance.Dispose();
            throw;
        }
    }

    internal void PowerChanged(object? sender, PowerModeChangedEventArgs args) => PowerChanged(args.Mode);

    internal void PowerChanged(PowerModes mode)
    {
        if (mode == PowerModes.Suspend)
        {
            suspended = true;
            Interlocked.Exchange(ref interrupted, 1);
        }
        else if (mode == PowerModes.Resume)
            suspended = false;
    }

    /// <summary>
    /// A laptop left alone in class would fall asleep, and lose the lesson. On battery the screen stays on too:
    /// there Windows soon ends the other requests once the screen is off.
    /// </summary>
    private void KeepAwake(bool wanted)
    {
        var onBattery = wanted && StayAwake.OnBattery;
        if (wanted && awake?.ScreenOn == onBattery)
            return;
        var previous = awake;
        awake = wanted ? new StayAwake(onBattery) : null;
        previous?.Dispose();
        if (awake?.Problem is { } problem)
            Log("Windows may fall asleep during this recording. " + problem);
    }

    /// <summary>In the same file as on the Mac. What cannot be written must not stop a recording.</summary>
    private void Log(string message)
    {
        try
        {
            var folder = Directory.CreateDirectory(Path.Combine(captureHome, "logs"));
            File.AppendAllText(Path.Combine(folder.FullName, "capture.err.log"), $"{DateTimeOffset.UtcNow:O} {message}{Environment.NewLine}");
        }
        catch (Exception error) when (ResourceError(error)) { }
    }

    /// <summary>
    /// NAudio stops the device in an unguarded `finally` on its own thread. When Windows refuses, because
    /// the device is gone, that exception would end the recorder: here it is one more lost microphone.
    /// </summary>
    internal bool MicrophoneFailed(Exception error)
    {
        if (recorder is not { } microphone || !ResourceError(error))
            return false;
        microphone.Fail(error);
        return true;
    }

    internal async Task RunAsync(CancellationToken cancellation)
    {
        try
        {
            while (!cancellation.IsCancellationRequested && await TickAsync(DateTimeOffset.UtcNow))
                await Task.Delay(500, cancellation);
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        {
        }
        finally
        {
            await StopAsync(DateTimeOffset.UtcNow, "Capture shut down", interrupt: true);
            KeepAwake(false);
            foreach (var export in exports.Values)
            {
                try { await export.Task; }
                catch (Exception error) when (ResourceError(error)) { }
            }
            await FinishExports();
            title = "Capture stopped";
            PersistRuntime(DateTimeOffset.UtcNow, stopped: true);
        }
    }

    /// <summary>One 500 ms iteration; false once Capture is disabled and idle.</summary>
    internal async Task<bool> TickAsync(DateTimeOffset now)
    {
        if (Interlocked.Exchange(ref interrupted, 0) != 0)
        {
            await StopAsync(now, "Windows sleep interrupted recording", interrupt: true);
            // The computer may wake up at home: only a lesson of the calendar goes on by itself.
            waiting = null;
            retryAt.Clear();
            // Windows ended the request with the sleep: what goes on after it needs a new one.
            KeepAwake(false);
        }
        if (suspended)
            return true;
        var valid = Reload();
        await FinishExports();
        FollowTimetable();
        if (current is not null)
        {
            if (recorder?.Completed.IsCompleted == true)
            {
                // Another microphone is usually ready in seconds; one that keeps failing is retried more slowly.
                var lost = current.Event;
                var repeated = retryAt.TryGetValue(lost.Id, out var last) && now - last < TimeSpan.FromMinutes(1);
                retryAt[lost.Id] = now.AddSeconds(repeated ? 30 : 5);
                if (lost.SourceID == "manual")
                    waiting = lost;
                await StopAsync(now, "Microphone recording interrupted", interrupt: true);
                Announce("Recording failed", "The microphone stopped; trying again until the lesson ends");
            }
            else if (now >= current.Event.StopAt)
                await StopAsync(now, "Scheduled end");
        }
        if (valid && !config.Enabled && current is null && exports.Count == 0)
            return false;
        if (valid && config.Enabled)
        {
            await HandleRequests(now);
            ReconcileElapsed(now);
            if (current is null)
                StartScheduled(now);
            RecoverAutomatically(now);
            SyncCalendar(now);
        }
        // Also while it waits to try a lost microphone again.
        KeepAwake(current is not null || config.Enabled && Due(now).Any());
        if (now >= nextStatus)
            PersistRuntime(now);
        return true;
    }

    private static void ValidateState(CaptureConfig next, Schedule nextSchedule)
    {
        if (next.SchemaVersion != 1 || nextSchedule.SchemaVersion != 1
            || next.CourseCodes is null || nextSchedule.Events is null
            || !Path.IsPathFullyQualified(next.StageDirectory) || !Path.IsPathFullyQualified(next.OutputDirectory))
            throw new InvalidDataException("Unsupported Capture configuration or schedule");
    }

    private bool Reload()
    {
        try
        {
            var next = CaptureJson.Read<CaptureConfig>(configPath);
            var nextSchedule = CaptureJson.Read<Schedule>(schedulePath);
            ValidateState(next, nextSchedule);
            if (next.Revision != config.Revision || nextSchedule.Revision != schedule.Revision)
                RebuildBlockedEvents(next, nextSchedule);
            config = next;
            schedule = nextSchedule;
            return true;
        }
        catch (Exception error) when (ResourceError(error))
        {
            Announce("Capture configuration unavailable", error.Message);
            return false;
        }
    }

    /// <summary>A lesson that now ends later in the calendar is recorded to its new end. An earlier end cuts nothing short.</summary>
    private void FollowTimetable()
    {
        if (current is not { IsTest: false } session)
            return;
        var recorded = session.Event;
        var item = schedule.Events.FirstOrDefault(item => session.IsAttemptOf(item) && item.Eligibility == "SCHEDULED" && !blocked.ContainsKey(item.Id));
        if (item is null || item.StopAt <= recorded.StopAt)
            return;
        var ends = item.EndsAt > recorded.EndsAt ? item.EndsAt : recorded.EndsAt;
        current = session with { Event = recorded with { EndsAt = ends, StopAt = item.StopAt } };
        Keep(current);
    }

    private void RebuildBlockedEvents(CaptureConfig next, Schedule timetable)
    {
        blocked.Clear();
        var eligible = timetable.Events.Where(item => item.Eligibility == "SCHEDULED").ToArray();
        foreach (var eventGroup in eligible.GroupBy(item => item.Id).Where(group => group.Count() > 1))
            blocked[eventGroup.Key] = "Duplicate calendar event";
        foreach (var item in eligible.Where(item => !item.ValidWindow(next.CourseCodes)))
            blocked[item.Id] = "Invalid recording details or time window";

        var valid = eligible.Where(item => !blocked.ContainsKey(item.Id)).OrderBy(item => item.StartsAt).ToArray();
        foreach (var group in valid.GroupBy(item => item.OutputStem, StringComparer.OrdinalIgnoreCase).Where(group => group.Count() > 1))
            foreach (var item in group)
                blocked[item.Id] = "Duplicate recording filename";
        for (var first = 0; first < valid.Length; first++)
            for (var second = first + 1; second < valid.Length && valid[second].StartsAt < valid[first].EndsAt; second++)
            {
                blocked[valid[first].Id] = "Overlapping lectures";
                blocked[valid[second].Id] = "Overlapping lectures";
            }
    }

    /// <summary>The lessons to record now, also one that waits before its next attempt.</summary>
    private IEnumerable<Lesson> Due(DateTimeOffset now)
    {
        // A recording started by hand goes on before the calendar, and also while automatic recording is paused.
        IEnumerable<Lesson> candidates = waiting is not null && waiting.IsCurrent(now) && !Recorded(waiting) ? [waiting]
            : config.Paused ? [] : Begun(now).Concat(schedule.Events.Where(item => item.IsCurrent(now) && !blocked.ContainsKey(item.Id))
                .OrderBy(item => item.RecordAt));
        return candidates.Where(item => !Stopped(item) && !Recorded(item) && !Exporting(item.Id));
    }

    /// <summary>
    /// Lessons interrupted while they were recorded, over which the timetable has put another one since:
    /// the one already begun goes on, to the end it had.
    /// </summary>
    private IEnumerable<Lesson> Begun(DateTimeOffset now) => sessions.Values
        .Where(s => s.Status is "INTERRUPTED" or "FAILED" && !s.IsTest && s.Segments.Length != 0 && s.Event.IsCurrent(now)
            && schedule.Events.Any(item => (item.GaveWay || blocked.ContainsKey(item.Id)) && s.IsAttemptOf(item)))
        .Select(s => s.Event);

    private void StartScheduled(DateTimeOffset now)
    {
        var item = Due(now).FirstOrDefault(item => retryAt.GetValueOrDefault(item.Id) <= now);
        if (item is null)
            return;
        try
        {
            Begin(item, now);
        }
        catch (Exception error) when (ResourceError(error) || error is InvalidOperationException)
        {
            // A live installer holds the lease only temporarily. Retry after
            // it releases the lock, if this worker has not been stopped.
            if (error is not CaptureBusyException)
            {
                if (!retryAt.ContainsKey(item.Id))
                    Notify("La registrazione non parte", item); // Once: it is tried again until the lesson ends.
                retryAt[item.Id] = now.AddSeconds(30);
            }
            Announce("Recording failed", error.Message);
        }
    }

    private CaptureSession? Last(Lesson item) => sessions.Values.Where(s => s.IsAttemptOf(item)).MaxBy(s => s.ActualStart);

    private bool Stopped(Lesson item) => Last(item)?.Stopped == true;

    /// <summary>Saved, and not started again by the student after a stop: that attempt is protected like the first.</summary>
    private bool Recorded(Lesson item) => HasOutput(item) && Last(item)?.Status is not ("INTERRUPTED" or "FAILED");

    /// <summary>The attempt that has lost its microphone and would be tried again.</summary>
    private CaptureSession? Waiting(DateTimeOffset now) => sessions.Values.Where(s => s.Status is "INTERRUPTED" or "FAILED" && !s.IsTest
        && !s.Stopped && s.Event.IsCurrent(now) && retryAt.ContainsKey(s.Event.Id)).MaxBy(s => s.ActualStop);

    private void Begin(Lesson item, DateTimeOffset now, string? requestID = null, bool isTest = false)
    {
        if (current is not null)
            throw new InvalidOperationException("A recording is already active");
        if ((!isTest && (!item.ValidWindow(config.CourseCodes) || blocked.ContainsKey(item.Id) && !Begun(now).Contains(item)))
            // What the student stopped only the student starts again: the rest of the lesson is another file.
            || !item.IsCurrent(now) || (!isTest && !Stopped(item) && (Recorded(item) || Exporting(item.Id))))
            throw new InvalidOperationException("Recording is unavailable or existing audio was retained");

        EnsureUpdateLease();
        try
        {
            var earlier = isTest ? [] : sessions.Values.Where(s => s.IsAttemptOf(item)
                && s.Status is "INTERRUPTED" or "FAILED" && !s.IsTest).OrderBy(s => s.ActualStart).ToArray();
            if (earlier.LastOrDefault(s => StageSegments(s).Length != 0) is { } previous)
            {
                // Also when the timetable has changed since: one file for the lesson, to the end it has now.
                current = previous with
                {
                    Event = previous.Event with { EndsAt = item.EndsAt, StopAt = item.StopAt }, ActualStop = null, Status = "RECORDING", Partial = true,
                    Reason = "Resumed after interruption; audio contains a gap", RequestID = requestID,
                    OutputPath = null, ExportSHA256 = null, ExportTemporaryPath = null, Stopped = false
                };
            }
            else
            {
                // A failed attempt without audio keeps its identity: retries must not pile up.
                var id = earlier.LastOrDefault()?.Id ?? Guid.NewGuid().ToString();
                var late = !isTest && now > item.StartsAt.AddSeconds(5);
                var reason = late ? "Started late; beginning of the lesson was not recorded" : "";
                var directory = Path.Combine(config.StageDirectory, isTest ? Path.Combine("tests", id) : id);
                current = new CaptureSession(1, id, item, directory, now, null, "RECORDING",
                    late, reason, [], null, config.OutputDirectory, null, requestID, isTest);
            }
            Save(current);
            recorder = new MicrophoneRecording(current.Directory);
            recorder.Start();
            if (!isTest)
                waiting = null;
            Announce(isTest ? "Microphone test" : "Recording", item.Title);
            Notify("Registrazione in corso", item);
            PersistRuntime(now);
        }
        catch (Exception error) when (ResourceError(error))
        {
            if (error is UnauthorizedAccessException
                || error is System.Runtime.InteropServices.COMException com && com.HResult == unchecked((int)0x80070005))
                permission = "DENIED";
            recorder?.Dispose();
            recorder = null;
            var failed = current;
            current = null;
            try
            {
                if (failed is not null)
                    Save(failed with { Status = "FAILED", ActualStop = now, Partial = true, Reason = error.Message });
            }
            finally
            {
                ReleaseWhenIdle();
            }
            throw;
        }
    }

    private async Task StopAsync(DateTimeOffset now, string reason, bool interrupt = false, string? requestID = null)
    {
        // Only the student's stop has a request: it also ends an attempt that is waiting for its microphone.
        if ((current ?? (requestID is null ? null : Waiting(now))) is not { } session)
        {
            if (requestID is not null)
                Respond(requestID, "REJECTED", "No active recording");
            return;
        }
        if (recorder is { } microphone)
        {
            try
            {
                var error = await microphone.StopAsync();
                if (error is not null)
                {
                    interrupt = true;
                    reason = error.Message;
                }
            }
            catch (Exception error) when (ResourceError(error))
            {
                interrupt = true;
                reason = error.Message;
            }
            finally
            {
                microphone.Dispose();
                recorder = null;
                current = null;
            }
        }
        if (requestID is not null && !session.IsTest)
            waiting = null;

        var segments = StageSegments(session);
        if (segments.Length != 0)
            permission = "AUTHORIZED";
        var early = !session.IsTest && now < session.Event.EndsAt.AddSeconds(-5);
        if (!string.IsNullOrWhiteSpace(session.Reason))
            reason = session.Reason + "; " + reason;
        session = session with
        {
            ActualStop = now, Partial = session.Partial || interrupt || early,
            Reason = reason, Segments = segments, RequestID = requestID ?? session.RequestID, Stopped = requestID is not null
        };
        if (interrupt || segments.Length == 0)
        {
            session = session with { Status = interrupt ? "INTERRUPTED" : "FAILED", Partial = true };
            Keep(session);
            ReleaseWhenIdle();
            Notify("Registrazione interrotta", session.Event);
            if (requestID is not null)
                Respond(requestID, session.Status, segments.Length == 0 ? "No microphone audio was captured" : reason, session);
            return;
        }
        Notify("Registrazione terminata", session.Event);
        try
        {
            QueueExport(session, requestID);
        }
        catch (Exception error) when (ResourceError(error))
        {
            session = session with { Status = "FAILED", Partial = true, Reason = error.Message };
            Keep(session);
            ReleaseWhenIdle();
            if (requestID is not null)
                Respond(requestID, session.Status, error.Message, session);
            Announce("Audio export unavailable", error.Message);
            NotSaved(session);
        }
    }

    private void QueueExport(CaptureSession value, string? requestID = null, Action<bool>? done = null)
    {
        EnsureUpdateLease();
        var before = sessions.GetValueOrDefault(value.Id, value);
        try
        {
            if (!value.IsTest)
                value = WithFreeName(value);
            var destination = value.IsTest ? Path.Combine(value.Directory, "microphone-test.m4a")
                : Path.Combine(value.DestinationDirectory, value.Event.OutputStem + ".m4a");
            if (File.Exists(destination))
                throw new IOException("Existing output retained");

            var temporary = Path.Combine(Path.GetDirectoryName(destination)!, $".capture-{value.Id}-{Guid.NewGuid():N}.tmp");
            var session = value with
            {
                Status = "EXPORTING", Segments = StageSegments(value), RequestID = requestID ?? value.RequestID,
                OutputPath = destination, ExportSHA256 = null, ExportTemporaryPath = temporary
            };
            Save(session);
            // Both arguments are derived from this worker's private state; the
            // CLI shares the workspace path via argv, not shell expansion.
            var export = RunPythonExport(session.Id, config.PythonExecutable);
            exports.Add(session.Id, (session, export, done));
            if (current is null)
                Announce("Saving audio", value.Event.Title);
            PersistRuntime(DateTimeOffset.UtcNow);
        }
        catch
        {
            // Not begun: it is still to be saved.
            if (!exports.ContainsKey(value.Id))
                sessions[value.Id] = before;
            ReleaseWhenIdle();
            throw;
        }
    }

    private async Task<double> RunPythonExport(string id, string python)
    {
        using var process = StartPython(python, ["export", "--workspace", workspace, "--session", id], "mynotes.capture_windows", redirect: true);
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(30));
        try
        {
            await process.WaitForExitAsync(deadline.Token);
        }
        catch (OperationCanceledException)
        {
            process.Kill(entireProcessTree: true);
            await process.WaitForExitAsync();
            throw new IOException("Capture export exceeded the time limit");
        }
        var result = await stdout;
        _ = await stderr;
        if (process.ExitCode != 0 || !double.TryParse(result.Trim(), CultureInfo.InvariantCulture, out var seconds) || !double.IsFinite(seconds) || seconds <= 0)
            throw new IOException("Audio conversion failed; staged recording preserved for recovery");
        return seconds;
    }

    private async Task FinishExports()
    {
        foreach (var entry in exports.Where(entry => entry.Value.Task.IsCompleted).ToArray())
        {
            var (session, task, done) = entry.Value;
            var success = false;
            try
            {
                var temporary = session.ExportTemporaryPath!;
                var duration = await task;
                session = session with { DurationSeconds = duration, ExportSHA256 = Hash(temporary) };
                Save(session);
                File.Move(temporary, session.OutputPath!, overwrite: false);
                session = FinalizeExport(session);
                success = true;
            }
            catch (Exception error) when (ResourceError(error))
            {
                // The room of what was written may be what the next attempt needs.
                try { File.Delete(session.ExportTemporaryPath!); }
                catch (Exception refused) when (ResourceError(refused)) { }
                // A successful move may have been followed by a failed metadata
                // write. Keep the digest so startup can reconcile that move.
                var full = !session.IsTest && !Room(session);
                if (full)
                    automaticRecoveryAttempted.Remove(session.Id);
                session = session with { Status = "FAILED", Partial = true, Reason = full ? DiskFull : error.Message };
                Keep(session);
                NotSaved(session);
            }
            finally
            {
                exports.Remove(entry.Key);
                ReleaseWhenIdle();
            }
            if (session.RequestID is { } id && done is null)
                Respond(id, session.Status, success ? "Audio saved" : session.Reason, session);
            done?.Invoke(success);
            if (current is null)
                Announce(success ? "Audio saved" : "Audio export failed", success ? session.Event.Title : session.Reason);
        }
    }

    private CaptureSession FinalizeExport(CaptureSession session)
    {
        var final = session with
        {
            Status = session.Partial ? "PARTIAL" : "COMPLETED",
            ExportTemporaryPath = null
        };
        if (final.IsTest)
            CaptureJson.Write(final.OutputPath + ".capture.json", final);
        // The file is there: the next start says so again, by its digest.
        Keep(final);
        return final;
    }

    private async Task HandleRequests(DateTimeOffset now)
    {
        foreach (var path in Directory.EnumerateFiles(requestDirectory, "*.json").Order())
        {
            var id = Path.GetFileNameWithoutExtension(path);
            if (!Guid.TryParseExact(id, "N", out _) && !Guid.TryParseExact(id, "D", out _))
                continue;
            if (File.Exists(Path.Combine(responseDirectory, id + ".json")))
            {
                File.Delete(path);
                continue;
            }
            if (exports.Values.Any(entry => entry.Session.RequestID == id))
                continue;
            try
            {
                var request = CaptureJson.Read<ControlRequest>(path);
                if (request.Id != id || request.SchemaVersion != 1 || request.ExpiresAt < now
                    || request.CreatedAt > now.AddSeconds(5) || request.ExpiresAt < request.CreatedAt
                    || request.ExpiresAt - request.CreatedAt > TimeSpan.FromMinutes(1))
                    throw new InvalidDataException("Expired or invalid request");
                if (sessions.Values.FirstOrDefault(s => s.RequestID == id) is { } previous)
                {
                    Respond(id, previous.Status, "Previously accepted action", previous);
                    continue;
                }
                switch (request.Action)
                {
                    case "start" when request.Payload.Event is { } item && item.StopAt <= now.AddHours(12):
                        Begin(item, now, id);
                        Respond(id, "RECORDING", "Recording started", current);
                        break;
                    case "test":
                        var end = now.AddMinutes(1);
                        var test = new Lesson(Guid.NewGuid().ToString(), "test", "TEST", 1, now, end, now, end,
                            "UTC", "Microphone test", "SCHEDULED", "");
                        Begin(test, now, id, isTest: true);
                        Respond(id, "RECORDING", "60-second microphone test started", current);
                        break;
                    case "stop":
                        await StopAsync(now, "Stopped manually", requestID: id);
                        break;
                    case "recover":
                        RecoverRequested(request.Payload.SessionID, id);
                        break;
                    default:
                        Respond(id, "REJECTED", "Unknown action or invalid recording details");
                        break;
                }
            }
            catch (Exception error) when (ResourceError(error) || error is InvalidOperationException)
            {
                Respond(id, "REJECTED", error.Message);
            }
        }
    }

    private void RecoverRequested(string? requested, string id)
    {
        if (current is not null)
            throw new InvalidOperationException("Stop the recording before recovering staged audio");
        var eligible = RecoveryCandidates().Where(s => requested is null || s.Id == requested).ToArray();
        if (eligible.Length == 0)
            throw new InvalidOperationException("No eligible staged session");
        if (requested is null && eligible.GroupBy(s => s.Event.OutputStem, StringComparer.OrdinalIgnoreCase).Any(group => group.Count() != 1))
            throw new InvalidOperationException("Multiple attempts exist; specify --session");

        var remaining = eligible.Length;
        var successes = 0;
        foreach (var session in eligible)
        {
            void Done(bool ok)
            {
                if (ok)
                    successes++;
                if (--remaining == 0)
                    Respond(id, successes == eligible.Length ? "PARTIAL" : "FAILED", $"Recovered {successes}/{eligible.Length} attempts",
                        eligible.Length == 1 ? sessions[session.Id] : null);
            }
            try
            {
                // A single recovery has a durable request association of its own.
                QueueExport(session with { Partial = true, Reason = "Recovered staged audio; verify coverage", RequestID = null },
                    eligible.Length == 1 ? id : null, Done);
            }
            catch (Exception error) when (ResourceError(error))
            {
                Announce("Recovery failed", error.Message);
                Done(false);
            }
        }
        // A grouped request is in flight until the export callbacks publish its response.
        if (eligible.Length > 1 && remaining > 0)
        {
            CaptureJson.Write(Path.Combine(responseDirectory, id + ".json"), new ControlResponse("EXPORTING", id, "Recovering staged audio", null, null));
            File.Delete(Path.Combine(requestDirectory, id + ".json"));
        }
    }

    private IEnumerable<CaptureSession> RecoveryCandidates() => sessions.Values.Where(session =>
        (session.Status is "INTERRUPTED" or "FAILED") && !session.IsTest && !Exporting(session.Event.Id)
        && !HasOutput(session.Event, session.DestinationDirectory, session) && StageSegments(session).Length != 0);

    /// <summary>
    /// Whether the file of this attempt fits on its disk. A piece lasts half a minute at most, 360 KB of the file,
    /// whatever format this version or an earlier one staged it in; the rest is margin.
    /// </summary>
    private static bool Room(CaptureSession session)
    {
        try
        {
            return new DriveInfo(Path.GetFullPath(session.DestinationDirectory)).AvailableFreeSpace
                > StageSegments(session).Length * 480_000L + (1 << 20);
        }
        catch (Exception error) when (ResourceError(error))
        {
            return true; // A folder on the network has no drive to ask.
        }
    }

    private void RecoverAutomatically(DateTimeOffset now)
    {
        if (now < nextRecovery)
            return;
        // What the student stopped does not wait for the end of the lesson, if the recorder restarted before saving it.
        // Two attempts of a lesson are two files: each has its own name.
        foreach (var session in RecoveryCandidates().Where(s => (s.Event.StopAt <= now || s.Stopped && s.Status == "INTERRUPTED") && current?.Event.Id != s.Event.Id)
                     .OrderBy(s => s.ActualStart).ToArray())
        {
            if (automaticRecoveryAttempted.Contains(session.Id))
                continue;
            if (!Room(session))
            {
                // It waits in staging, and is saved as soon as there is room.
                nextRecovery = now.AddSeconds(30);
                if (current is null)
                    Announce("Audio export unavailable", DiskFull);
                continue;
            }
            try
            {
                QueueExport(session with { Partial = true, Reason = "Recovered after interruption; verify coverage", RequestID = null });
                automaticRecoveryAttempted.Add(session.Id);
            }
            catch (Exception error) when (ResourceError(error))
            {
                // Not even begun, as when its state cannot be written: it is tried again.
                nextRecovery = now.AddSeconds(30);
                if (current is null)
                    Announce("Recovery unavailable", error.Message);
            }
        }
    }

    private void ReconcileElapsed(DateTimeOffset now)
    {
        foreach (var item in schedule.Events.Where(item => item.Eligibility == "SCHEDULED" && item.EndsAt <= now
                     && !blocked.ContainsKey(item.Id)))
        {
            if (sessions.Values.Any(session => session.Event.Id == item.Id))
                continue;
            var exists = HasOutput(item);
            Keep(new CaptureSession(1, Guid.NewGuid().ToString(), item, "", now, now, exists ? "EXISTING" : "MISSED",
                !exists, exists ? "Existing output retained" : "Recording window elapsed", [], null, config.OutputDirectory, null, null, false));
            // Not the whole semester that a new calendar brings.
            if (!exists && item.EndsAt > now.AddDays(-1))
                Notify("Lezione non registrata", item);
        }
    }

    /// <summary>Whether the lesson is saved. With an attempt, whether that attempt is: another one of the same lesson does not hold its audio.</summary>
    private bool HasOutput(Lesson item, string? folder = null, CaptureSession? attempt = null)
    {
        bool Own(CaptureSession session) => attempt is null ? session.IsAttemptOf(item) : session.Id == attempt.Id;

        folder ??= config.OutputDirectory;
        var named = new[] { item.OutputStem, item.LegacyStem }.SelectMany(name =>
            new[] { ".m4a", ".wav" }.Select(extension => Path.Combine(folder, name + extension))).Where(path => !WrittenBefore(path, item));
        var own = sessions.Values.Where(Own).Select(s => s.OutputPath).OfType<string>();
        var others = sessions.Values.Where(s => s.IsSaved && !Own(s)).Select(s => s.OutputPath).OfType<string>()
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        return named.Concat(own).Any(path => !others.Contains(path) && File.Exists(path));
    }

    /// <summary>A file older than the lesson is another one's: the numbers start again every semester, and last year's audio is still there.</summary>
    private static bool WrittenBefore(string path, Lesson item) => File.Exists(path) && File.GetLastWriteTimeUtc(path) < item.RecordAt.UtcDateTime;

    /// <summary>
    /// Audio never waits because its name is taken: it gets the one of repeated titles, with date and identity.
    /// The identity is new if another recording has it, or the library would show only one of the two.
    /// </summary>
    private CaptureSession WithFreeName(CaptureSession session)
    {
        var item = session.Event;
        var path = Path.Combine(session.DestinationDirectory, item.OutputStem + ".m4a");
        var saved = sessions.Values.Where(s => s.Id != session.Id && (s.IsSaved || s.Status == "EXPORTING")).ToArray();
        var taken = File.Exists(path) || saved.Any(s => s.Status == "EXPORTING" && path.Equals(s.OutputPath, StringComparison.OrdinalIgnoreCase));
        var known = item.RecordingID is not null && saved.Any(s => s.Event.RecordingID == item.RecordingID);
        return taken || known
            ? session with { Event = item with { RecordingID = Guid.NewGuid().ToString("N"), UniqueName = taken ? true : item.UniqueName } }
            : session;
    }

    private bool Exporting(string eventID) => exports.Values.Any(entry => entry.Session.Event.Id == eventID);

    private void LoadSessions()
    {
        foreach (var path in Directory.EnumerateFiles(sessionDirectory, "*.json"))
        {
            try
            {
                var session = CaptureJson.Read<CaptureSession>(path);
                if (session.SchemaVersion != 1 || !Guid.TryParse(session.Id, out _) || session.Id != Path.GetFileNameWithoutExtension(path))
                    continue;
                sessions[session.Id] = session;
                if (session.Status is "RECORDING" or "EXPORTING" || (session.Status == "FAILED" && session.ExportSHA256 is not null))
                {
                    if (session.ExportSHA256 is not null && session.OutputPath is { } output && File.Exists(output)
                        && string.Equals(Hash(output), session.ExportSHA256, StringComparison.OrdinalIgnoreCase))
                    {
                        FinalizeExport(session);
                        continue;
                    }
                    Save(session with
                    {
                        Status = "INTERRUPTED", Partial = true, ActualStop = session.ActualStop ?? DateTimeOffset.UtcNow,
                        Reason = "Capture restarted during recording or export; staged audio retained",
                        Segments = StageSegments(session)
                    });
                }
            }
            catch (Exception error) when (ResourceError(error))
            {
                Announce("A Capture session could not be restored", error.Message);
            }
        }
    }

    private static string[] StageSegments(CaptureSession session) => Directory.Exists(session.Directory)
        ? Directory.EnumerateFiles(session.Directory, "*.wav").Where(path => new FileInfo(path).Length > 44).Order(StringComparer.Ordinal).ToArray()
        : [];

    private void Save(CaptureSession session)
    {
        // Memory first: with a full disk the recorder still knows what it recorded.
        sessions[session.Id] = session;
        CaptureJson.Write(Path.Combine(sessionDirectory, session.Id + ".json"), session);
    }

    /// <summary>Saves what can wait to be written: a full disk must not end the recorder, which has the audio to save.</summary>
    private void Keep(CaptureSession session)
    {
        try
        {
            Save(session);
        }
        catch (Exception error) when (ResourceError(error))
        {
            Announce("Recording state could not be saved", error.Message);
        }
    }

    private void Respond(string id, string status, string message, CaptureSession? session = null)
    {
        try
        {
            CaptureJson.Write(Path.Combine(responseDirectory, id + ".json"),
                new ControlResponse(status, id, message, session?.Id, session?.OutputPath));
            File.Delete(Path.Combine(requestDirectory, id + ".json"));
        }
        catch (Exception error) when (ResourceError(error))
        {
            // The request stays there, and is answered when there is room.
            Log("Request not answered. " + error.Message);
        }
    }

    private void SyncCalendar(DateTimeOffset now)
    {
        if (calendarSync is { HasExited: true })
        {
            if (calendarSync.ExitCode != 0)
                Announce("Calendar update unsuccessful", "Check the calendar source in MyNotes");
            calendarSync.Dispose();
            calendarSync = null;
        }
        if (calendarSync is not null || now < nextSync || config.Sources is not { Length: > 0 })
            return;
        nextSync = now.AddMinutes(5);
        try
        {
            calendarSync = StartPython(config.PythonExecutable, ["capture", "sync", "--workspace", workspace, "--if-due", "--json"]);
        }
        catch (Exception error) when (ResourceError(error))
        {
            Announce("Calendar sync unavailable", error.Message);
        }
    }

    private Process StartPython(string python, string[] arguments, string module = "mynotes", bool redirect = false)
    {
        if (!Path.IsPathFullyQualified(python) || !Path.GetExtension(python).Equals(".exe", StringComparison.OrdinalIgnoreCase))
            throw new IOException("Capture requires a native Python executable");
        var start = new ProcessStartInfo(python)
        {
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = redirect, RedirectStandardError = redirect
        };
        start.Environment["MYNOTES_CAPTURE_HOME"] = captureHome;
        start.ArgumentList.Add("-I");
        start.ArgumentList.Add("-X");
        start.ArgumentList.Add("utf8");
        start.ArgumentList.Add("-m");
        start.ArgumentList.Add(module);
        foreach (var argument in arguments)
            start.ArgumentList.Add(argument);
        return Process.Start(start) ?? throw new IOException("Cannot start Capture runtime");
    }

    private void PersistRuntime(DateTimeOffset now, bool stopped = false)
    {
        nextStatus = now.AddSeconds(4);
        try
        {
            CaptureJson.Write(Path.Combine(stateDirectory, "runtime.json"), new
            {
                SchemaVersion = 1, Pid = stopped ? 0 : Environment.ProcessId, UpdatedAt = now,
                Recording = current is not null, Exporting = exports.Count != 0,
                MicrophonePermission = permission, Title = title, Detail = detail,
                CurrentSession = current, WaitingSession = stopped || current is not null ? null : Waiting(now), Sessions = sessions.Values.OrderByDescending(s => s.ActualStart).ToArray(),
                Capabilities = new[] { "standalone-recordings-v1", "calendar-recordings-v1" },
                ScheduleIssues = schedule.Events.Where(item => blocked.ContainsKey(item.Id))
                    .Select(item => $"{item.Title}: {blocked[item.Id]}").ToArray(), BlockedEvents = blocked
            });
        }
        catch (Exception error) when (ResourceError(error))
        {
            // Only what is shown: never a reason to stop a recording.
            Log("Status not written. " + error.Message);
        }
    }

    private void Announce(string message, string details)
    {
        title = message;
        detail = details;
        nextStatus = DateTimeOffset.MinValue;
    }

    /// <summary>
    /// The words are those of Linux. Whatever Windows does with them, also nothing for a long time, the recording goes on.
    /// A test needs none: the student is looking at the app.
    /// </summary>
    private void Notify(string title, Lesson lesson)
    {
        if (lesson.SourceID == "test")
            return;
        Task.Run(() =>
        {
            try { Notice.Show(title, lesson.Title); }
            catch (Exception error) { Log("Notification not shown. " + error.Message); }
        });
    }

    /// <summary>Once for each attempt: it is tried again by itself.</summary>
    private void NotSaved(CaptureSession session)
    {
        if (notSaved.Add(session.Id))
            Notify("Audio non salvato", session.Event);
    }

    private void EnsureUpdateLease()
    {
        if (updateLease is not null)
            return;
        try
        {
            updateLease = CaptureLease.Acquire(Path.Combine(captureHome, "update.lock"));
        }
        catch (IOException error) when ((error.HResult & 0xffff) == 33)
        {
            throw new CaptureBusyException(error);
        }
    }

    private void ReleaseWhenIdle()
    {
        if (current is not null || exports.Count != 0)
            return;
        updateLease?.Dispose();
        updateLease = null;
    }

    private static string Hash(string path)
    {
        using var stream = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(stream));
    }

    private static bool ResourceError(Exception error) => error is IOException or UnauthorizedAccessException or JsonException
        or ArgumentException or System.ComponentModel.Win32Exception or System.Runtime.InteropServices.COMException or TimeoutException;

    public void Dispose()
    {
        recorder?.Dispose();
        awake?.Dispose();
        calendarSync?.Dispose();
        updateLease?.Dispose();
        instance.Dispose();
    }

    private sealed class CaptureBusyException(Exception inner) : IOException("Capture is blocked during an application update", inner)
    {
    }
}
