using System.Collections.Concurrent;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using Microsoft.Win32;
using MyNotes.Capture;
using NAudio.Wave;

// The worker starts its own Python for the export: this program answers in its place,
// joining the staged segments, so that the real session files and renames are exercised.
if (args is ["-I", "-X", "utf8", "-m", "mynotes.capture_windows", "export", "--workspace", var root, "--session", var id])
{
    if (File.Exists(Path.Combine(root, "export-fails")))
        return 1;
    var receipt = CaptureJson.Read<CaptureSession>(Path.Combine(root, "state", "capture", "sessions", id + ".json"));
    var staged = Directory.GetFiles(receipt.Directory, "*.wav").Order(StringComparer.Ordinal).ToArray();
    File.WriteAllText(receipt.ExportTemporaryPath!, string.Concat(staged.Select(path => File.ReadAllText(path).Trim())));
    Console.WriteLine(staged.Length);
    return 0;
}

// Headphones unplugged mid-lesson: the same attempt goes on, and one file holds both halves.
// Started by hand it is the same, also while automatic recording is paused.
foreach (var byHand in new[] { false, true })
{
    using var lab = new Lab(byHand: byHand);
    await lab.Tick();
    MicrophoneRecording.Live!.Lose("first half");
    MicrophoneRecording.Missing = true;
    await lab.Tick(1);
    Check(MicrophoneRecording.Live is null && lab.Title == "Recording failed", "A lost microphone is reported, not shown as recording.");
    Check(lab.Status.WaitingSession?.Id == lab.Session.Id, "The app knows what waits for the microphone, to offer Stop.");
    await lab.Tick(4);
    Check(MicrophoneRecording.Attempts == 1, "The first retry waits five seconds.");
    await lab.Tick(1);
    Check(MicrophoneRecording.Attempts == 2 && lab.Title == "Recording failed", "The first retry finds no microphone yet.");
    MicrophoneRecording.Missing = false;
    await lab.Tick(29);
    Check(MicrophoneRecording.Attempts == 2, "After a failed start the next retry waits thirty seconds.");
    await lab.Tick(1);
    Check(MicrophoneRecording.Live is not null && lab.Title == "Recording", "The lesson goes on when the microphone is back.");
    Check(lab.Status.WaitingSession is null, "Nothing waits any more.");
    MicrophoneRecording.Live!.Write("second half");
    await lab.FinishLesson();
    Check(lab.Session is { Status: "PARTIAL", Partial: true } && lab.Audio == "first half|second half|", "One partial file holds both halves.");
}

// The audio library throws on its own thread when the device is gone: the recorder survives and goes on.
Worker? watched = null;
ExceptionHandling.SetUnhandledExceptionHandler(error => watched?.MicrophoneFailed(error) == true);
using (var lab = new Lab())
{
    await lab.Tick();
    watched = lab.Worker;
    MicrophoneRecording.Live!.Write("before");
    var audio = new Thread(() => throw new COMException("The audio device was disconnected", unchecked((int)0x88890004)));
    audio.Start();
    audio.Join();
    await lab.Tick(1);
    Check(MicrophoneRecording.Live is null && lab.Title == "Recording failed", "The loss is noticed.");
    await lab.Tick(5);
    MicrophoneRecording.Live!.Write("after");
    await lab.FinishLesson();
    Check(lab.Session.Status == "PARTIAL" && lab.Audio == "before|after|", "The lesson goes on after the library failed.");
    watched = null;
}

// A microphone that keeps dying is retried slowly, always in the same attempt.
using (var lab = new Lab())
{
    for (var second = 0; second <= 125; second++)
    {
        await lab.Tick(second == 0 ? 0 : 1);
        MicrophoneRecording.Live?.Lose("x");
    }
    // Started at once, then again at 6, 37, 68 and 99 s.
    Check(MicrophoneRecording.Attempts == 5, $"A failing microphone is not hammered ({MicrophoneRecording.Attempts} attempts).");
    await lab.FinishLesson();
    Check(lab.Session.Status == "PARTIAL" && lab.Audio == "x|x|x|x|x|", "Every attempt ends in the one file.");
}

// No microphone at the start: retries do not pile up, and what comes later is recorded.
using (var lab = new Lab())
{
    MicrophoneRecording.Missing = true;
    for (var retry = 0; retry < 3; retry++)
        await lab.Tick(30);
    Check(MicrophoneRecording.Attempts == 3 && lab.Session.Status == "FAILED", "Failed starts share one attempt.");
    MicrophoneRecording.Missing = false;
    await lab.Tick(30);
    MicrophoneRecording.Live!.Write("late");
    await lab.FinishLesson();
    Check(lab.Session.Status == "PARTIAL" && lab.Audio == "late|", "A late start is saved and marked partial.");
}

// The student stops: nothing starts again by itself, even when the export or the microphone fails.
using (var lab = new Lab())
{
    await lab.Tick();
    MicrophoneRecording.Live!.Write("stopped");
    File.WriteAllText(lab.ExportFails, "");
    lab.Request("stop");
    await lab.Settle();
    Check(lab.Session.Status == "FAILED", "The export failed.");
    await lab.Tick(60);
    lab.Restart();
    await lab.Tick(60);
    Check(MicrophoneRecording.Attempts == 1, "A failed export does not restart a lesson that the student stopped, nor does a new recorder.");
    File.Delete(lab.ExportFails);
    lab.Request("start");
    await lab.Tick();
    Check(MicrophoneRecording.Live is not null, "The student can start it again.");
    MicrophoneRecording.Live!.Lose("again");
    await lab.Tick(1);
    await lab.Tick(5);
    Check(MicrophoneRecording.Live is not null, "Started again, it is protected again.");
    await lab.FinishLesson();
    Check(lab.Session.Status == "PARTIAL" && lab.Audio == "stopped|again|", "Its audio is all there when the lesson ends.");
}
using (var lab = new Lab())
{
    await lab.Tick();
    MicrophoneRecording.Live!.Write("stopped");
    MicrophoneRecording.Live!.StopError = new COMException("device lost");
    lab.Request("stop");
    await lab.Settle();
    await lab.Tick(60);
    Check(MicrophoneRecording.Attempts == 1 && lab.Session.Status == "PARTIAL" && lab.Audio == "stopped|", "An error while stopping saves the audio and does not restart.");
}
foreach (var byHand in new[] { false, true })
{
    using var lab = new Lab(byHand: byHand);
    await lab.Tick();
    MicrophoneRecording.Live!.Lose("before");
    await lab.Tick(1);
    lab.Request("stop");
    await lab.Settle();
    Check(lab.Session.Status == "PARTIAL" && lab.Audio == "before|", "A stop between two attempts saves what was recorded.");
    await lab.Tick(60);
    Check(MicrophoneRecording.Attempts == 1, "A stop between two attempts is a stop.");
}
using (var lab = new Lab())
{
    await lab.Tick();
    MicrophoneRecording.Live!.Write("stopped");
    lab.Request("stop");
    await lab.Tick();
    Check(lab.Session.Status == "EXPORTING", "The file is not saved yet.");
    lab.Restart();
    await lab.Settle();
    await lab.Tick(60);
    Check(MicrophoneRecording.Attempts == 1 && lab.Session.Status == "PARTIAL" && lab.Audio == "stopped|", "A recorder restarted before the file was saved finishes the job.");
}

// Stopped by mistake and saved: the student starts it again, and the rest is another file, protected like the first.
using (var lab = new Lab())
{
    await lab.Tick();
    MicrophoneRecording.Live!.Write("before");
    lab.Request("stop");
    await lab.Settle();
    await lab.Tick(60);
    Check(MicrophoneRecording.Live is null, "A stop is a stop, also when its file is saved.");
    lab.Request("start");
    await lab.Tick();
    Check(MicrophoneRecording.Live is not null, "The student can start it again after its file is saved.");
    MicrophoneRecording.Live!.Lose("after");
    await lab.Tick(1);
    await lab.Tick(5);
    Check(MicrophoneRecording.Live is not null, "The rest is protected too.");
    MicrophoneRecording.Live!.Write("again");
    await lab.Until(lab.Moved(0).StopAt);
    Check(lab.Recorded is [{ Audio: "before|" }, { Audio: "after|again|", Session.Status: "PARTIAL" }], "The rest of the lesson is another file.");
}

// The recorder is killed: the segments on disk are found and the lesson goes on in the same attempt.
using (var lab = new Lab())
{
    await lab.Tick();
    MicrophoneRecording.Live!.Write("before the crash");
    Check(lab.Session.Segments.Length == 0, "The open segment is not in the session file.");
    lab.Restart();
    Check(lab.Session is { Status: "INTERRUPTED", Segments.Length: 1 }, "The segment on disk is found.");
    await lab.Tick(1);
    MicrophoneRecording.Live!.Write("after");
    await lab.FinishLesson();
    Check(lab.Session.Status == "PARTIAL" && lab.Audio == "before the crash|after|", "A restart costs a gap.");
}

// The lecture goes on and the calendar says so: it is recorded to its new end. An earlier end cuts nothing short,
// and a lesson that would run over another one keeps the end it had.
foreach (var (change, minutes) in new[] { ("longer", 92), ("shorter", 62), ("moved", 62), ("over another", 62) })
{
    using var lab = new Lab();
    await lab.Tick();
    lab.Reschedule(change);
    await lab.Tick(60);
    await lab.Tick(minutes * 60 - 61);
    Check(MicrophoneRecording.Live is not null, "Still recording one second before the end: " + change);
    MicrophoneRecording.Live!.Write("to the end");
    await lab.Tick(1);
    Check(MicrophoneRecording.Live is null, "Stopped at the end: " + change);
    await lab.Settle();
    Check(lab.Audio == "to the end|" && !lab.Session.Partial, "The whole lesson is there: " + change);
}

// The teacher does not come: what was recorded on Monday is not Friday's lesson, also when both have the same number.
foreach (var first in new[] { "stopped", "recorded" })
{
    using var lab = new Lab();
    await lab.Tick();
    MicrophoneRecording.Live!.Write("empty room");
    if (first == "stopped")
    {
        lab.Request("stop");
        await lab.Settle();
    }
    else
        await lab.FinishLesson();
    var friday = lab.Moved(4 * 24 * 60);
    lab.Timetable(friday);
    await lab.Until(friday.StartsAt);
    Check(MicrophoneRecording.Live is not null, "A lesson moved to another day is recorded there: " + first);
    MicrophoneRecording.Live!.Write("the lesson");
    await lab.Until(friday.StopAt);
    Check(lab.Recorded is [{ Audio: "empty room|" }, { Audio: "the lesson|", Session.Status: "COMPLETED" }], "Both recordings are there: " + first);
    Check(lab.Recorded.Select(item => item.Session.Event.RecordingID).Distinct().Count() == 2, "The library shows one audio for each identity.");
    await lab.Until(friday.StopAt.AddMinutes(-10));
    Check(MicrophoneRecording.Live is null, "Friday's lesson is not recorded twice.");
}

// Moved by minutes, or longer, after it was recorded: it is the same lesson.
foreach (var (moved, minutes) in new[] { (10, 60), (-10, 80), (0, 120), (30, 60) })
    foreach (var first in new[] { "stopped", "recorded" })
    {
        using var lab = new Lab();
        await lab.Tick();
        MicrophoneRecording.Live!.Write("once");
        if (first == "stopped")
        {
            await lab.Tick(50 * 60);
            lab.Request("stop");
            await lab.Settle();
        }
        else
            await lab.FinishLesson();
        lab.Timetable(lab.Moved(moved, minutes));
        for (var wait = 0; wait < 4; wait++)
            await lab.Tick(120);
        Check(MicrophoneRecording.Attempts == 1 && lab.Audio == "once|", $"The same lesson is not recorded twice: {moved} {minutes} {first}");
    }

// The timetable changes during a lesson: the attempt after an interruption joins the one before, which would never become a file.
foreach (var change in new[] { "ends before", "ends later", "a lesson right after", "starts later", "another title" })
    foreach (var lost in new[] { "microphone", "sleep", "restart" })
    {
        using var lab = new Lab();
        await lab.Tick();
        var next = change switch
        {
            "ends before" => lab.Moved(0, 50),
            "ends later" => lab.Moved(0, 70),
            "starts later" => lab.Moved(5),
            "another title" => lab.Moved(0) with { Title = "FISICA (Aula 3)" },
            _ => lab.Moved(0) with { StopAt = lab.Moved(0).EndsAt }
        };
        if (change == "a lesson right after")
            lab.Timetable(next, lab.Moved(60) with { Id = "after", Title = "CHIMICA 1", RecordingID = "fedcba9876543210fedcba9876543210" });
        else
            lab.Timetable(next);
        await lab.Tick(60);
        if (lost == "microphone")
        {
            MicrophoneRecording.Live!.Lose("first half");
            await lab.Tick(1);
        }
        else
        {
            MicrophoneRecording.Live!.Write("first half");
            if (lost == "sleep")
            {
                lab.Worker.PowerChanged(PowerModes.Suspend);
                lab.Worker.PowerChanged(PowerModes.Resume);
            }
            else
                lab.Restart();
        }
        await lab.Tick(600);
        await lab.Until(next.StopAt.AddSeconds(-1));
        Check(MicrophoneRecording.Live is not null, $"The lesson goes on to the end it has now: {change} {lost}");
        MicrophoneRecording.Live!.Write("second half");
        await lab.Until(next.StopAt);
        Check(lab.Recorded is [{ Audio: "first half|second half|", Session.Status: "PARTIAL" }], $"One file for the lesson: {change} {lost}");
    }

// What 0.5.0 left in staging: two attempts of a lesson are two files, also when the second already has the name.
foreach (var second in new[] { "saved", "staged" })
{
    using var lab = new Lab();
    var over = lab.Moved(-180);
    lab.Timetable(over);
    lab.Staged(over with { EndsAt = over.EndsAt.AddMinutes(10) }, over.StartsAt, "first");
    lab.Staged(over, over.StartsAt.AddMinutes(30), "second", saved: second == "saved");
    lab.Restart();
    for (var turn = 0; turn < 3; turn++)
        await lab.Until(over.EndsAt.AddMinutes(60 + turn));
    Check(lab.Recorded is [{ Audio: "first|", Session.Status: "PARTIAL" }, { Audio: "second|", Session.Status: "PARTIAL" }], "Each part reaches the student: " + second);
    Check(lab.Recorded.Select(item => item.Session.Event.RecordingID).Distinct().Count() == 2, "Each part has its identity: " + second);
}

// New semester, numbers from 1 again, last year's audio still in the folder: nothing is skipped and nothing is replaced.
using (var lab = new Lab())
{
    var old = lab.PutAudio("FISICA_L02.m4a", "last year", yearsAgo: 1);
    await lab.Tick();
    Check(MicrophoneRecording.Live is not null, "Last year's audio does not stand for this year's lesson.");
    MicrophoneRecording.Live!.Write("this year");
    await lab.FinishLesson();
    Check(lab.Recorded is [{ Audio: "this year|", Session.Status: "COMPLETED" }] && File.ReadAllText(old) == "last year", "A new name, and the old file as it was.");
}
using (var lab = new Lab())
{
    lab.PutAudio("FISICA_L02.m4a", "this lesson", yearsAgo: 0);
    await lab.Tick(60);
    Check(MicrophoneRecording.Attempts == 0, "The file of this lesson still stands for it.");
}

// A file that takes the name during the lesson does not cost the audio, and stays as it is.
using (var lab = new Lab())
{
    await lab.Tick();
    MicrophoneRecording.Live!.Write("the lesson");
    var own = lab.PutAudio("FISICA_L02.m4a", "put here by the student", yearsAgo: 0);
    await lab.FinishLesson();
    Check(lab.Recorded is [{ Audio: "the lesson|", Session.Status: "COMPLETED" }] && File.ReadAllText(own) == "put here by the student", "Both files are there.");
}

// A lesson put over the one being recorded, then an interruption: the one already begun goes on, to the end it had.
foreach (var lost in new[] { "microphone", "sleep", "restart" })
    foreach (var foundBy in new[] { "the calendar", "the recorder", "nobody" })
    {
        using var lab = new Lab();
        await lab.Tick();
        var eligibility = foundBy == "the calendar" ? "CONFLICT" : "SCHEDULED";
        var begun = foundBy == "nobody" ? lab.Moved(0) with { Eligibility = "CANCELLED", ReasonCode = "OTHER_LESSON" } : lab.Moved(0) with { Eligibility = eligibility };
        lab.Timetable(begun, lab.Moved(30) with
        {
            Id = "over", Title = "Ricevimento", RecordingID = "fedcba9876543210fedcba9876543210", Eligibility = eligibility
        });
        await lab.Tick(60);
        if (lost == "microphone")
        {
            MicrophoneRecording.Live!.Lose("first half");
            await lab.Tick(1);
        }
        else
        {
            MicrophoneRecording.Live!.Write("first half");
            if (lost == "sleep")
            {
                lab.Worker.PowerChanged(PowerModes.Suspend);
                lab.Worker.PowerChanged(PowerModes.Resume);
            }
            else
                lab.Restart();
        }
        await lab.Tick(10);
        Check(MicrophoneRecording.Live is not null, $"The lesson already begun goes on: {lost} {foundBy}");
        MicrophoneRecording.Live!.Write("second half");
        await lab.FinishLesson();
        Check(lab.Recorded is [{ Audio: "first half|second half|", Session.Status: "PARTIAL" }], $"One file: {lost} {foundBy}");
        Check((MicrophoneRecording.Live is not null) == (foundBy == "nobody"), $"The other one starts only if nobody has to choose: {lost} {foundBy}");
        if (foundBy != "nobody")
            continue;
        MicrophoneRecording.Live!.Write("the other one");
        await lab.Until(lab.Moved(30).StopAt);
        Check(MicrophoneRecording.Live is null && lab.Recorded is [_, { Audio: "the other one|", Session.Status: "PARTIAL" }], $"Both lessons are files: {lost}");
    }

// A repeated weekly title takes the unique file name chosen by the engine.
using (var lab = new Lab(uniqueName: true))
{
    await lab.Tick();
    MicrophoneRecording.Live!.Write("weekly");
    await lab.FinishLesson();
    Check(Path.GetFileName(lab.Session.OutputPath) == "1791792000-FISICA-2-0123456789abcdef0123456789abcdef.m4a", "The unique name is the engine's.");
}

// The computer stays awake while it records or waits for its microphone, and only then. Lab checks it in every
// case above: while it records, after a stop, after the end, after a restart. Here the rest.
using (var lab = new Lab())
{
    await lab.Tick();
    await lab.Tick(60);
    Check(StayAwake.Active == 1 && StayAwake.Made == 1, "One request lasts for the whole recording.");
    MicrophoneRecording.Live!.Write("before the sleep");
    lab.Worker.PowerChanged(PowerModes.Suspend);
    await lab.Tick(1);
    Check(StayAwake.Active == 0 && lab.Session.Status == "INTERRUPTED", "The sleep ends the request.");
    lab.Worker.PowerChanged(PowerModes.Resume);
    await lab.Tick(60);
    Check(StayAwake.Active == 1 && StayAwake.Made == 2, "The lesson goes on after the sleep, awake again.");
    lab.Worker.PowerChanged(PowerModes.Suspend);
    lab.Worker.PowerChanged(PowerModes.Resume);
    await lab.Tick(1);
    Check(StayAwake.Active == 1 && StayAwake.Made == 3, "A request that slept is not trusted, even if the worker saw only the wake.");
    using var exit = new CancellationTokenSource();
    exit.Cancel();
    await lab.Worker.RunAsync(exit.Token);
    Check(StayAwake.Active == 0 && MicrophoneRecording.Live is null, "Closing the recorder ends the request.");
}
foreach (var end in new[] { "the microphone is back", "the lesson ends", "the student stops", "the computer sleeps" })
{
    using var lab = new Lab(byHand: true);
    await lab.Tick();
    MicrophoneRecording.Missing = true;
    MicrophoneRecording.Live!.Lose("before");
    await lab.Tick(1);
    await lab.Tick(5);
    await lab.Tick(1);
    Check(MicrophoneRecording.Live is null && StayAwake.Active == 1 && StayAwake.Made == 1, "It stays awake while it waits for its microphone.");
    MicrophoneRecording.Missing = false;
    if (end == "the microphone is back")
    {
        await lab.Tick(30);
        Check(MicrophoneRecording.Live is not null && StayAwake.Made == 1, "The same request goes on.");
        continue;
    }
    if (end == "the lesson ends")
        await lab.FinishLesson();
    else if (end == "the student stops")
        lab.Request("stop");
    else
    {
        lab.Worker.PowerChanged(PowerModes.Suspend);
        lab.Worker.PowerChanged(PowerModes.Resume);
    }
    await lab.Tick(1);
    await lab.Tick(1);
    Check(MicrophoneRecording.Live is null && StayAwake.Active == 0, $"It may sleep when {end}.");
    await lab.Tick(2);
    Check(lab.Status.WaitingSession is null, $"The app does not say that it tries again when {end}.");
}
using (var lab = new Lab())
{
    await lab.Tick();
    Check(StayAwake.Screens == 0, "Plugged in, the screen may turn off.");
    StayAwake.OnBattery = true;
    await lab.Tick(1);
    Check(StayAwake.Screens == 1 && StayAwake.Active == 1, "On battery the screen stays on.");
    MicrophoneRecording.Live!.Lose("before");
    await lab.Tick(1);
    Check(StayAwake.Screens == 1 && MicrophoneRecording.Live is null, "Also while it waits for its microphone.");
    StayAwake.OnBattery = false;
    await lab.Tick(1);
    Check(StayAwake.Screens == 0 && StayAwake.Active == 1, "Plugged in again, the screen may turn off again.");
    await lab.Tick(60);
    Check(StayAwake.Made == 3, "Only a change makes a new request.");
}
using (var lab = new Lab())
{
    StayAwake.Refusal = "Access is denied.";
    await lab.Tick();
    await lab.Tick(1);
    MicrophoneRecording.Live!.Write("recorded all the same");
    await lab.FinishLesson();
    Check(lab.Session.Status == "COMPLETED" && lab.Audio == "recorded all the same|", "A refusal does not stop the recording.");
    Check(lab.Log.Split("Access is denied.").Length == 2, "The refusal is in the log, once.");
}

// With the app closed, what happens to a lesson is said by a notification.
using (var lab = new Lab())
{
    MicrophoneRecording.Missing = true;
    await lab.Tick();
    await Notice.Said("La registrazione non parte: FISICA 2");
    await lab.Tick(30);
    MicrophoneRecording.Missing = false;
    await lab.Tick(30);
    await Notice.Said("Registrazione in corso: FISICA 2"); // Not twice that it did not start.
    MicrophoneRecording.Live!.Lose("first half");
    await lab.Tick(1);
    await Notice.Said("Registrazione interrotta: FISICA 2");
    await lab.Tick(30);
    await Notice.Said("Registrazione in corso: FISICA 2");
    MicrophoneRecording.Live!.Write("second half");
    File.WriteAllText(lab.ExportFails, "");
    await lab.FinishLesson();
    await Notice.Said("Registrazione terminata: FISICA 2", "Audio non salvato: FISICA 2");
}
using (var lab = new Lab())
{
    lab.Timetable(lab.Moved(-60 * 24 * 30) with { Id = "last month" }, lab.Moved(-180) with { Id = "this morning", Title = "CHIMICA 1", RecordingID = "fedcba9876543210fedcba9876543210" });
    await lab.Tick();
    await Notice.Said("Lezione non registrata: CHIMICA 1");
    lab.Request("test");
    await lab.Tick();
    Check(MicrophoneRecording.Live is not null, "The microphone is tried.");
    await Notice.Said();
}
// What a calendar has besides the lessons of the courses: no microphone, and no word that it was missed.
using (var lab = new Lab())
{
    lab.Timetable(lab.Moved(0) with { Eligibility = "CANCELLED", ReasonCode = "NOT_A_LESSON" });
    await lab.Tick();
    await lab.Tick(60);
    Check(MicrophoneRecording.Attempts == 0, "An event that is not a lesson is not recorded.");
    await lab.Until(lab.Moved(0).StopAt);
    Check(MicrophoneRecording.Attempts == 0 && lab.Recorded is [], "Nothing is kept of it.");
    await Notice.Said();
}
foreach (var trouble in new[] { "refused", "never answered" })
{
    using var lab = new Lab();
    Notice.Answer = trouble == "refused" ? () => throw new COMException("The notification platform is unavailable.") : () => Thread.Sleep(Timeout.Infinite);
    await lab.Tick();
    MicrophoneRecording.Live!.Write("recorded all the same");
    await lab.FinishLesson();
    Check(lab.Session.Status == "COMPLETED" && lab.Audio == "recorded all the same|", "A notification does not disturb a recording: " + trouble);
}

// A status that cannot be written, as on a full disk, does not stop the recording.
using (var lab = new Lab())
{
    await lab.Tick();
    File.Delete(lab.StatusFile);
    Directory.CreateDirectory(lab.StatusFile);
    await lab.Tick(5);
    MicrophoneRecording.Live!.Write("the whole lesson");
    Directory.Delete(lab.StatusFile);
    await lab.Tick(5);
    Check(lab.Title == "Recording", "The status is written again as soon as it can be.");
    await lab.FinishLesson();
    Check(lab.Session.Status == "COMPLETED" && lab.Audio == "the whole lesson|", "The lesson is whole.");
}

// Nothing can be written when the lesson ends, as on a full disk: the recorder stays alive, says so, and saves the lesson later.
using (var lab = new Lab())
{
    await lab.Tick();
    MicrophoneRecording.Live!.Write("the whole lesson");
    lab.SessionsWritable(false);
    await lab.Tick(62 * 60);
    await lab.Tick(5);
    Check(MicrophoneRecording.Live is null && lab.Title == "Recovery unavailable", "The status says that the audio is not saved yet.");
    lab.SessionsWritable(true);
    await lab.Tick(30);
    await lab.Settle();
    Check(lab.Session.Status == "PARTIAL" && lab.Audio == "the whole lesson|", "The lesson is saved as soon as it can be.");
}

// Windows does not replace a file that somebody is reading: the write waits for the reader.
{
    var shared = Directory.CreateTempSubdirectory("MyNotes status ").FullName;
    var status = Path.Combine(shared, "status.json");
    CaptureJson.Write(status, "before");
    var reader = new FileStream(status, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
    var closing = Task.Run(async () =>
    {
        await Task.Delay(50);
        reader.Dispose();
    });
    CaptureJson.Write(status, "after");
    await closing;
    Check(CaptureJson.Read<string>(status) == "after", "A reader does not lose what the recorder writes.");
    Directory.Delete(shared, recursive: true);
}

// Every format that Windows gives becomes one channel of 16 bits: the same sound, of the same length.
foreach (var channels in new[] { 1, 2, 4, 6 })
    foreach (var format in new[]
             {
                 WaveFormat.CreateIeeeFloatWaveFormat(48_000, channels), new WaveFormatExtensible(48_000, 32, channels),
                 new WaveFormat(48_000, 16, channels), new WaveFormatExtensible(48_000, 16, channels),
                 new WaveFormat(48_000, 24, channels), new WaveFormatExtensible(48_000, 24, channels), new WaveFormat(48_000, 32, channels)
             })
    {
        var voice = Sound.Voice(1);
        var heard = Sound.Mix(format, Enumerable.Repeat(voice, channels).ToArray());
        Check(heard.Length == voice.Length && heard.Zip(voice).All(pair => Math.Abs(pair.First - pair.Second) <= 1.5 / 32768), $"The same sound: {format}");
    }
Check(new[] { new WaveFormat(48_000, 8, 2), new WaveFormat(48_000, 64, 2), WaveFormat.CreateALawFormat(8_000, 1) }.All(format => MonoMixer.For(format) is null),
    "A format it does not know is staged as it is.");

// No voice is lost or halved, whatever the channel it is on.
{
    var stereo = WaveFormat.CreateIeeeFloatWaveFormat(48_000, 2);
    var (voice, other, silence, hiss) = (Sound.Voice(3), Sound.Voice(3, pitch: 210), new float[3 * 48_000], Sound.Hiss(3));
    float[] Upside(float[] sound) => sound.Select(value => -value).ToArray();
    foreach (var (name, left, right) in new[] { ("left", voice, silence), ("right", silence, voice), ("upside down", voice, Upside(voice)), ("beside a hiss", voice, hiss) })
        Check(Math.Abs(Sound.Level(Sound.Mix(stereo, left, right), voice)) < 0.1, "The voice keeps its level: " + name);
    // The average of the four channels would be silent.
    Check(Math.Abs(Sound.Level(Sound.Mix(WaveFormat.CreateIeeeFloatWaveFormat(48_000, 4), voice, Upside(voice), voice, Upside(voice)), voice)) < 0.1, "Four microphones, two of them upside down.");
    var both = Sound.Mix(stereo, voice, other);
    Check(Sound.Level(both, voice) > -3.5 && Sound.Level(both, other) > -3.5, "Two people, each with a microphone, are both heard.");
    // The voice comes after a silence, passes to the other channel, and one sample is not a number.
    var (first, second) = (silence.Concat(voice).Concat(silence).ToArray(), silence.Concat(silence).Concat(voice).ToArray());
    first[10] = float.NaN;
    var passed = Sound.Mix(stereo, first, second);
    Check(passed[..silence.Length].All(value => value == 0), "Silence stays silence.");
    Check(Math.Abs(Sound.Level(passed[silence.Length..^silence.Length], voice)) < 0.1 && Sound.Level(passed[^silence.Length..], voice) > -3, "The voice is followed.");
    Check(Sound.Mix(stereo, Array.ConvertAll(voice, value => value * 9), silence).Max() > 0.99f, "What is too loud is cut, not turned over.");
}

// A piece of half a minute is a quarter of what it was, and a WAV file like any other.
{
    var stereo = WaveFormat.CreateIeeeFloatWaveFormat(48_000, 2);
    var folder = Directory.CreateTempSubdirectory("MyNotes pieces ").FullName;
    var (before, after) = (Path.Combine(folder, "before.wav"), Path.Combine(folder, "after.wav"));
    var voice = Sound.Voice(30);
    var recorded = Sound.Bytes(stereo, voice, voice);
    var mono = MonoMixer.For(stereo)!;
    using (var writer = new WaveFileWriter(before, stereo))
        writer.Write(recorded);
    using (var writer = new WaveFileWriter(after, mono.Format))
        writer.Write(mono.Convert(recorded));
    using (var reader = new WaveFileReader(after))
        Check(reader.WaveFormat is { Encoding: WaveFormatEncoding.Pcm, SampleRate: 48_000, BitsPerSample: 16, Channels: 1 } && reader.TotalTime == TimeSpan.FromSeconds(30), "Half a minute.");
    var (was, now) = (new FileInfo(before).Length, new FileInfo(after).Length);
    Console.WriteLine($"Half a minute in staging: {was:N0} bytes before, {now:N0} now.");
    Check(now * 4 <= was + 256, "A quarter of the space.");
    Directory.Delete(folder, recursive: true);
}

Console.WriteLine("Capture worker tests passed.");
return 0;

static void Check(bool result, string message)
{
    if (!result)
        throw new InvalidOperationException(message);
}

/// <summary>Sounds made here, and what the recorder writes of them when they come from a microphone.</summary>
internal static class Sound
{
    private const int Rate = 48_000;

    /// <summary>Vowels of a low voice, with a pause after each.</summary>
    internal static float[] Voice(int seconds, double pitch = 120) => Enumerable.Range(0, seconds * Rate).Select(index =>
    {
        var time = index / (double)Rate;
        var syllable = Math.Max(0, Math.Sin(2 * Math.PI * 2.5 * time));
        return (float)(0.2 * syllable * Enumerable.Range(1, 12).Sum(harmonic => Math.Sin(2 * Math.PI * pitch * harmonic * time) / harmonic));
    }).ToArray();

    internal static float[] Hiss(int seconds)
    {
        var random = new Random(1);
        return Enumerable.Range(0, seconds * Rate).Select(_ => (random.NextSingle() - 0.5f) * 0.01f).ToArray();
    }

    internal static byte[] Bytes(WaveFormat format, params float[][] channels)
    {
        var isFloat = format.Encoding == WaveFormatEncoding.IeeeFloat || format is WaveFormatExtensible && format.BitsPerSample == 32;
        return Enumerable.Range(0, channels[0].Length).SelectMany(frame => channels.SelectMany(channel => isFloat
            ? BitConverter.GetBytes(channel[frame])
            : BitConverter.GetBytes((int)Math.Clamp(channel[frame] * 2147483648d, int.MinValue, int.MaxValue))[(4 - format.BitsPerSample / 8)..])).ToArray();
    }

    /// <summary>Given twice a second, as Windows does, in parts that are not all alike.</summary>
    internal static float[] Mix(WaveFormat format, params float[][] channels)
    {
        var mono = MonoMixer.For(format)!;
        var recorded = Bytes(format, channels);
        var heard = new List<float>();
        for (int start = 0, turn = 0; start < recorded.Length; turn++)
        {
            var length = Math.Min((24_000 + turn % 3 * 480) * format.BlockAlign, recorded.Length - start);
            foreach (var sample in MemoryMarshal.Cast<byte, short>(mono.Convert(recorded.AsSpan(start, length))))
                heard.Add(sample / 32768f);
            start += length;
        }
        return heard.ToArray();
    }

    /// <summary>How loud this voice is in what was heard, in decibels: 0 as it was, less than -100 if it is not there.</summary>
    internal static double Level(float[] heard, float[] voice)
    {
        var there = heard.Zip(voice).Sum(pair => (double)pair.First * pair.Second) / voice.Sum(value => (double)value * value);
        return 20 * Math.Log10(Math.Abs(there) + 1e-9);
    }
}

/// <summary>One scheduled lesson, a clock that only moves when told, and a private folder.</summary>
internal sealed class Lab : IDisposable
{
    private readonly string folder = Directory.CreateTempSubdirectory("MyNotes capture à ").FullName;
    private readonly Lesson lesson;
    private DateTimeOffset now = new(2026, 10, 12, 8, 0, 0, TimeSpan.Zero);
    private int revision = 1;

    internal Lab(bool uniqueName = false, bool byHand = false)
    {
        MicrophoneRecording.Reset();
        StayAwake.Reset();
        Notice.Reset();
        // A link gives this program the name the worker requires; on Windows it already ends in .exe.
        var python = Environment.ProcessPath!;
        if (!OperatingSystem.IsWindows())
            python = File.CreateSymbolicLink(Path.Combine(folder, "python.exe"), python).FullName;
        var output = Directory.CreateDirectory(Path.Combine(folder, "output")).FullName;
        lesson = new Lesson("lesson", byHand ? "manual" : "calendar", null, null, now, now.AddHours(1), now, now.AddMinutes(62), "UTC",
            "FISICA 2", "SCHEDULED", "", "0123456789abcdef0123456789abcdef", UniqueName: uniqueName);
        CaptureJson.Write(Path.Combine(folder, "config", "capture.json"),
            new CaptureConfig(1, 1, true, byHand, output, Path.Combine(folder, "stage"), python, [], null));
        CaptureJson.Write(Path.Combine(folder, "state", "capture", "schedule.json"), new Schedule(1, 1, byHand ? [] : [lesson]));
        Worker = new Worker(folder, Path.Combine(folder, "home"));
        if (byHand)
            Request("start");
    }

    internal Worker Worker { get; private set; }
    internal string ExportFails => Path.Combine(folder, "export-fails");
    internal string Title => Status.Title;
    internal string StatusFile => Path.Combine(folder, "state", "capture", "runtime.json");
    internal Runtime Status => CaptureJson.Read<Runtime>(StatusFile);
    internal CaptureSession Session => CaptureJson.Read<CaptureSession>(
        Directory.GetFiles(Path.Combine(folder, "state", "capture", "sessions"), "*.json").Single());
    private CaptureSession[] Sessions => Directory.GetFiles(Path.Combine(folder, "state", "capture", "sessions"), "*.json")
        .Select(path => CaptureJson.Read<CaptureSession>(path)).OrderBy(session => session.ActualStart).ToArray();
    /// <summary>What was saved, in the order it was recorded.</summary>
    internal Saved[] Recorded => Sessions.Where(session => session.IsSaved)
        .Select(session => new Saved(session, File.ReadAllText(session.OutputPath!))).ToArray();
    internal string Log => File.ReadAllText(Path.Combine(folder, "home", "logs", "capture.err.log"));
    internal string Audio => File.ReadAllText(Directory.GetFiles(Path.Combine(folder, "output")).Single());

    internal async Task Tick(int seconds = 0)
    {
        now = now.AddSeconds(seconds);
        await Worker.TickAsync(now);
        if (MicrophoneRecording.Live is not null)
            CheckAwake(1);
    }

    private static void CheckAwake(int expected)
    {
        if (StayAwake.Active != expected || StayAwake.Screens != (StayAwake.OnBattery ? expected : 0))
            throw new InvalidOperationException($"{StayAwake.Active} requests to stay awake instead of {expected}, {StayAwake.Screens} with the screen on.");
    }

    /// <summary>Lets the export that was just queued finish; the clock stands still.</summary>
    internal async Task Settle()
    {
        await Tick();
        for (var wait = 0; Sessions.Any(session => session.Status == "EXPORTING") && wait < 300; wait++)
        {
            await Task.Delay(50);
            await Tick();
        }
        if (MicrophoneRecording.Live is null)
            CheckAwake(0);
    }

    internal async Task FinishLesson()
    {
        now = lesson.StopAt;
        await Settle();
    }

    /// <summary>Moves the clock to this instant and lets what is over be saved.</summary>
    internal async Task Until(DateTimeOffset instant)
    {
        now = instant;
        await Tick();
        for (var wait = 0; Sessions.Any(session => session.Status == "EXPORTING") && wait < 300; wait++)
        {
            await Task.Delay(50);
            await Tick();
        }
    }

    internal Lesson Moved(int byMinutes, int minutes = 60) => lesson with
    {
        StartsAt = lesson.StartsAt.AddMinutes(byMinutes), RecordAt = lesson.RecordAt.AddMinutes(byMinutes),
        EndsAt = lesson.StartsAt.AddMinutes(byMinutes + minutes), StopAt = lesson.StartsAt.AddMinutes(byMinutes + minutes + 2)
    };

    /// <summary>With a file where their folder should be, no session can be written.</summary>
    internal void SessionsWritable(bool writable)
    {
        var sessions = Path.Combine(folder, "state", "capture", "sessions");
        if (writable)
        {
            File.Delete(sessions);
            Directory.Move(sessions + " aside", sessions);
            return;
        }
        Directory.Move(sessions, sessions + " aside");
        File.WriteAllText(sessions, "");
    }

    /// <summary>A file that no attempt of this recorder has written.</summary>
    internal string PutAudio(string name, string audio, int yearsAgo)
    {
        var path = Path.Combine(folder, "output", name);
        File.WriteAllText(path, audio);
        File.SetLastWriteTimeUtc(path, now.AddYears(-yearsAgo).UtcDateTime);
        return path;
    }

    /// <summary>An attempt of twenty minutes that an earlier recorder left without its file, or already saved.</summary>
    internal void Staged(Lesson item, DateTimeOffset start, string audio, bool saved = false)
    {
        var id = Guid.NewGuid().ToString();
        var stage = Directory.CreateDirectory(Path.Combine(folder, "stage", id)).FullName;
        var segment = Path.Combine(stage, "0000000000000000001.wav");
        File.WriteAllText(segment, (audio + "|").PadRight(45));
        var output = Path.Combine(folder, "output");
        var path = saved ? Path.Combine(output, item.OutputStem + ".m4a") : null;
        if (path is not null)
            File.WriteAllText(path, audio + "|");
        CaptureJson.Write(Path.Combine(folder, "state", "capture", "sessions", id + ".json"), new CaptureSession(1, id, item, stage, start,
            start.AddMinutes(20), saved ? "PARTIAL" : "INTERRUPTED", true, "Windows sleep interrupted recording", [segment], path, output, null, null, false));
    }

    internal void Timetable(params Lesson[] lessons) => CaptureJson.Write(Path.Combine(folder, "state", "capture", "schedule.json"),
        new Schedule(1, ++revision, lessons));

    internal void Reschedule(string change)
    {
        var next = change switch
        {
            "shorter" => lesson with { EndsAt = lesson.EndsAt.AddMinutes(-30), StopAt = lesson.StopAt.AddMinutes(-30) },
            "moved" => lesson with { StartsAt = lesson.StartsAt.AddHours(3), RecordAt = lesson.RecordAt.AddHours(3), EndsAt = lesson.EndsAt.AddHours(3), StopAt = lesson.StopAt.AddHours(3) },
            _ => lesson with { EndsAt = lesson.EndsAt.AddMinutes(30), StopAt = lesson.StopAt.AddMinutes(30) }
        };
        var after = lesson with
        {
            Id = "after", Title = "CHIMICA 1", RecordingID = "fedcba9876543210fedcba9876543210",
            StartsAt = lesson.EndsAt.AddMinutes(10), RecordAt = lesson.EndsAt.AddMinutes(10),
            EndsAt = lesson.EndsAt.AddMinutes(70), StopAt = lesson.EndsAt.AddMinutes(70)
        };
        CaptureJson.Write(Path.Combine(folder, "state", "capture", "schedule.json"),
            new Schedule(1, 2, change == "over another" ? [next, after] : [next]));
    }

    internal void Request(string action)
    {
        var id = Guid.NewGuid().ToString();
        CaptureJson.Write(Path.Combine(folder, "state", "capture", "requests", id + ".json"),
            new ControlRequest(1, id, action, now, now.AddSeconds(60), new RequestPayload(action == "start" ? lesson : null, null)));
    }

    /// <summary>A new worker on the same files, without a clean stop.</summary>
    internal void Restart()
    {
        Worker.Dispose();
        CheckAwake(0);
        Worker = new Worker(folder, Path.Combine(folder, "home"));
    }

    public void Dispose()
    {
        Worker.Dispose();
        Directory.Delete(folder, recursive: true);
    }

    internal sealed record Saved(CaptureSession Session, string Audio);
    internal sealed record Runtime(string Title, CaptureSession? WaitingSession);
}

namespace MyNotes.Capture
{
    /// <summary>Stands in for Audio.cs, with the same members the worker uses.</summary>
    internal sealed class MicrophoneRecording : IDisposable
    {
        private readonly string folder;
        private readonly TaskCompletionSource<Exception?> completed = new();
        private static int written;

        internal static bool Missing;
        internal static int Attempts;
        internal static MicrophoneRecording? Live;
        internal Exception? StopError;

        internal MicrophoneRecording(string folder)
        {
            Attempts++;
            this.folder = folder;
            Directory.CreateDirectory(folder);
        }

        internal Task<Exception?> Completed => completed.Task;

        internal static void Reset() => (Missing, Attempts, Live) = (false, 0, null);

        internal static string Permission() => "NOT_DETERMINED";

        internal void Start()
        {
            if (Missing)
                throw new COMException("Element not found", unchecked((int)0x80070490));
            Live = this;
        }

        /// <summary>The worker counts a segment only when it is longer than a WAV header.</summary>
        internal void Write(string audio) => File.WriteAllText(Path.Combine(folder, $"{++written:0000000000000000000}.wav"), (audio + "|").PadRight(45));

        internal void Lose(string audio)
        {
            Write(audio);
            completed.TrySetResult(new COMException("The audio device was disconnected", unchecked((int)0x88890004)));
        }

        internal void Fail(Exception error) => completed.TrySetResult(error);

        internal Task<Exception?> StopAsync()
        {
            completed.TrySetResult(StopError);
            return completed.Task;
        }

        public void Dispose() => Live = null;
    }

    /// <summary>Stands in for Notice.cs and keeps what would be shown.</summary>
    internal static class Notice
    {
        private static ConcurrentQueue<string> shown = new();
        internal static Action? Answer;

        internal static void Reset() => (shown, Answer) = (new(), null);

        internal static void Show(string title, string text)
        {
            Answer?.Invoke();
            shown.Enqueue($"{title}: {text}");
        }

        /// <summary>These, in any order, and nothing else since the last time.</summary>
        internal static async Task Said(params string[] expected)
        {
            for (var wait = 0; shown.Count < expected.Length && wait < 100; wait++)
                await Task.Delay(20);
            await Task.Delay(50);
            var said = shown.ToArray();
            shown.Clear();
            if (!said.Order().SequenceEqual(expected.Order()))
                throw new InvalidOperationException($"Notifications: {string.Join(" | ", said)} instead of {string.Join(" | ", expected)}");
        }
    }

    /// <summary>Stands in for Power.cs and counts the requests that are active.</summary>
    internal sealed class StayAwake : IDisposable
    {
        internal static int Active;
        internal static int Screens;
        internal static int Made;
        internal static bool OnBattery;
        internal static string? Refusal;

        internal StayAwake(bool screenOn)
        {
            ScreenOn = screenOn;
            Active++;
            Made++;
            Screens += screenOn ? 1 : 0;
        }

        internal bool ScreenOn { get; }
        internal string? Problem { get; } = Refusal;

        internal static void Reset() => (Active, Screens, Made, OnBattery, Refusal) = (0, 0, 0, false, null);

        public void Dispose()
        {
            Active--;
            Screens -= ScreenOn ? 1 : 0;
        }
    }
}
