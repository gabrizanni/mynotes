import { plural } from "../plural";

export const activity = {
  title: "Activity",
  inProgress: "In progress",
  readyToTranscribe: "Ready to transcribe",
  toCheck: "To check",
  history: "History",
  notesJobs: "Notes jobs",
  pauseAll: "Pause all",
  resumeAll: "Resume all",
  atTheSameTime: "At the same time",
  atTheSameTimeHint: "More at once is faster but uses more of this computer.",
  transcribeAll: "Transcribe all",
  clearWaiting: "Clear waiting",
  controls: "Transcription queue",
  summary: (transcribing: number, toCheck: number) => {
    const parts: string[] = [];
    if (transcribing > 0) parts.push(plural("en", transcribing, { one: "1 transcribing", other: `${transcribing} transcribing` }));
    if (toCheck > 0) parts.push(`${toCheck} to check`);
    return parts.length > 0 ? parts.join(" · ") : "Nothing is waiting.";
  },
  paused: (waiting: number, finishing: number) => `Paused · ${waiting} waiting, ${finishing} finishing`,
  pausedBody: "Work already started finishes. The rest waits for you.",
  count: (n: number) => String(n),
  elapsed: (time: string) => `Transcribing for ${time}`,
  position: (n: number) => (n === 1 ? "Next in line" : `Number ${n} in line`),
  queued: "Waiting for a free slot",
  stopping: "Stopping. The audio is kept.",
  readyBody: "Not transcribed yet.",
  noCourse: "Needs a course",
  reasons: {
    failed: "Transcription stopped. The audio is saved.",
    interrupted: "Interrupted. Retry picks up where it stopped.",
    review: "Long silent parts. Check the audio, then retry.",
    outdated: "The audio changed after transcription.",
    waiting: "The audio isn't ready yet. It may still be saving.",
    archive: "Saving isn't finished yet.",
  },
  historyDone: (time: string) => `Transcribed in ${time}`,
  historyDoneShort: "Transcribed",
  historyRemoved: "Removed from the queue. The audio is kept.",
  actions: {
    remove: "Remove",
    cancel: "Interrupt",
    retry: "Retry",
    restart: "Retry from scratch",
    recover: "Recover",
    finish: "Finish saving",
    recreateText: "Recreate the TXT copy",
    more: (lesson: string) => `More actions for ${lesson}`,
    transcribe: "Transcribe",
  },
  notes: {
    started: (time: string) => `Started ${time}`,
    finished: (time: string) => `Finished ${time}`,
    open: "Open lesson",
    stop: "Stop",
    stopped: "The notes job is stopping. Progress is saved.",
    empty: "No notes jobs yet.",
  },
  done: {
    paused: "Transcription paused. Work already started finishes.",
    resumed: "Transcription resumed.",
    parallel: (n: number) => plural("en", n, { one: "One recording at a time.", other: `${n} recordings at the same time.` }),
    enqueued: (n: number, skipped = 0) => {
      if (n === 0) return "Nothing new to transcribe: these recordings are queued or done already.";
      const added = plural("en", n, { one: "1 recording added to the queue.", other: `${n} recordings added to the queue.` });
      return skipped > 0 ? `${added} ${plural("en", skipped, { one: "1 was left out: it isn't ready.", other: `${skipped} were left out: they aren't ready.` })}` : added;
    },
    cleared: "Waiting recordings removed. The audio is kept.",
    action: "Done.",
    saved: "Saving finished.",
    textRecreated: "TXT copy recreated.",
  },
  failed: "That didn't work. Check that MyNotes is running, then try again.",
  empty: "Nothing to transcribe.",
  emptyBody: "New recordings appear here when a lesson ends.",
  importAudio: "Import a recording",
  loadError: "Couldn't read the transcription queue. Try again.",
};
