/** The window shown when MyNotes' backend cannot run or cannot work, and when this window itself fails. */
export const backend = {
  /** By the engine's code (docs/SERVE.md, "What the student reads"). In Italian the engine's own sentence comes first. */
  workspace: {
    codes: {
      SETTINGS_DAMAGED: {
        title: "MyNotes' settings need repairing",
        body: "MyNotes cannot use its settings, but it kept a copy. Put it back and you find your courses and choices again. Lessons, transcripts and Word files were not touched.",
      },
      SETTINGS_LOST: {
        title: "MyNotes' settings are gone",
        body: "MyNotes cannot use its settings and has no copy of them. Start with new ones, then add your courses with the same names: their lessons come back. Transcripts and Word files were not touched.",
      },
      SETTINGS_NEWER: {
        title: "Update MyNotes to go on",
        body: "These settings were saved by a newer MyNotes. Update MyNotes on this computer, then open it again. Nothing was changed.",
      },
      SETTINGS_UNREADABLE: {
        title: "MyNotes cannot read its settings",
        body: "This computer does not let MyNotes read its settings. Check the permissions of its folder, then try again. Nothing was changed.",
      },
      WORKSPACE_GONE: {
        title: "MyNotes' work folder is not there",
        body: "The folder with your settings and lessons is not where it was. If you moved it, or it is in the Trash, put it back and try again: you find everything as it was. Nothing was deleted by MyNotes.",
      },
      WORKSPACE_UNREACHABLE: {
        title: "MyNotes' work folder is not connected",
        body: "Your settings and lessons are on a disk or in a cloud that is not connected now. Connect it, then try again. Nothing was lost.",
      },
    } as Readonly<Partial<Record<string, { title: string; body: string }>>>,
    unknown: { title: "MyNotes cannot work yet", body: "MyNotes cannot use its settings or its work folder. Try again; nothing was changed." },
    still: "I tried again: nothing has changed yet.",
    failed: "That did not work. Nothing was changed: try again.",
    works: "MyNotes works again.",
    restore: "Restore the settings",
    startSettings: "Start with new settings",
    restored: {
      RESTORED: "Your settings are back, as they were in the last copy.",
      RESET: "New settings are ready: choose your assistant and add your courses with the same names as before.",
      ALREADY_FINE: "The settings are fine: nothing was changed.",
    } as Readonly<Partial<Record<string, string>>>,
    createAsk: "Start over with a new folder…",
    createTitle: "Start over with a new folder?",
    createBody:
      "MyNotes makes an empty work folder in the same place: you choose your assistant and add your courses again. Your Word files are not touched. If you may still find the old folder, cancel and put it back first.",
    create: "Create the new folder",
    created: "The new folder is ready. Choose your assistant and add your courses.",
  },
  update: {
    title: "Update MyNotes",
    missingTitle: "Reinstall MyNotes",
    missingBody: "The components MyNotes uses to transcribe and write notes are missing from this computer. It takes a few minutes, without answering the first questions again.",
    missingKept: "Courses, lessons, recordings and Word files stay where they are.",
    missingStart: "Reinstall",
    missingRunning: "Installing. Keep this window open: MyNotes opens by itself as soon as it is done.",
    body: (installed: string, needed: string) => `This computer has MyNotes ${installed}, but this app needs MyNotes ${needed}.`,
    kept: "Courses, lessons, recordings and Word files stay where they are. The assistant you chose stays the same too.",
    start: "Update now",
    running: "Updating. Keep this window open: MyNotes opens by itself as soon as it is done.",
  },
  oldApps: {
    body: (names: string) =>
      `An earlier app is still on this Mac: ${names}. You do not need it any more: move it to the Trash, so you do not open it instead of this one. Courses, recordings and Word files are not inside it.`,
    show: "Show in Finder",
  },
  failure: {
    title: "MyNotes stopped working",
    crashLoop: (count: number) =>
      `The part of MyNotes that does the work stopped ${count} times in a row. Try again; if it keeps stopping, copy the details for whoever helps you.`,
    mismatch: "This app and the installed MyNotes do not match. Update MyNotes, then try again.",
    other: "MyNotes could not start the part that does the work. Try again; if it fails again, copy the details for whoever helps you.",
    detailsLabel: "Last messages from MyNotes",
    noDetails: "MyNotes wrote no message before it stopped.",
    retry: "Try again",
    copied: "Details copied",
    copyFailed: "Copying was blocked: select the details and copy them by hand.",
  },
  crash: {
    title: "This window ran into a problem",
    body: "Recordings and notes are not affected. Reload the window; if it happens again, copy the details.",
    reload: "Reload window",
  },
};
