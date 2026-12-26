# Install, update, repair

[Italiano](INSTALL.it.md)

## What you need

- A Mac with Apple Silicon (M1 or newer) and macOS 14 or later.
- About 5 GB of free space the first time, 1 GB for an update. The first download is about 1 GB.
- An AI assistant, installed as a **command-line tool** and signed in with your own account. Its
  desktop or web app is not enough. A free Claude account does not include Claude Code.

You do not need Python, Homebrew or Xcode.

## Install the assistant

MyNotes shows these steps, with a **Copy** button, when it does not find the program.

1. Open the window where you type commands. Mac: press ⌘ and the space bar, type Terminal, press
   Return. Windows: press the Start key, type PowerShell, press Enter. Linux: press Ctrl+Alt+T.
2. Paste the line of your assistant, press Enter and wait until it has finished.
3. Codex and Antigravity: close that window, open a new one, type the word in **Sign in** and press
   Enter. Claude Code: come back to MyNotes, which finds it by itself, and press **Sign in**. In a
   terminal the word `claude` may not work, because its installer does not change the terminal's settings.

| Assistant | Mac and Linux | Windows (PowerShell) | Sign in |
| --- | --- | --- | --- |
| [Codex](https://learn.chatgpt.com/docs/codex/cli) | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 \| iex"` | `codex`, then Sign in with ChatGPT |
| [Antigravity](https://antigravity.google/docs/cli/) | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `irm https://antigravity.google/cli/install.ps1 \| iex` | `agy`, then Google in the browser |
| [Claude Code](https://code.claude.com/docs/en/setup) | `curl -fsSL https://claude.ai/install.sh \| bash` | `irm https://claude.ai/install.ps1 \| iex` | **Sign in** in MyNotes, then your account in the browser |

If MyNotes asks you to **update** the assistant, it gives you another line to paste: the one above
updates Codex, but not Antigravity.

MyNotes looks for the program again by itself. If it still does not find it, close MyNotes
completely (on Windows: right-click its icon near the clock, then **Quit MyNotes**) and open it again.

On Windows 11 and Linux MyNotes is still being checked on real computers: a [release](https://github.com/gabrizanni/mynotes/releases) that carries a package to
try says how to install it. [Windows](https://github.com/gabrizanni/mynotes/blob/main/windows/PARITY.md) · [Linux](LINUX.md)

## First installation

1. Download the `.dmg` from [Releases](https://github.com/gabrizanni/mynotes/releases).
2. Open it and drag **MyNotes** into **Applications**.
3. Open it from there. If macOS blocks it, see below.
4. Choose the language and the assistant. **Continue** starts the download; keep answering while
   it goes on. MyNotes installs its private Python, the recorder, the speech model and
   LibreOffice, then tries a transcription and a Word file.

If the network drops or you close the app, press **Retry**: it starts again from where it was.

### If macOS blocks the app

The app is not notarized by Apple. Try to open it once, then go to **System Settings → Privacy &
Security**, find the message about MyNotes and choose **Open Anyway**. This is an exception for
this app only: do not turn off the protections of macOS. A Mac managed by a school or a company
may not allow it. [Apple's guide](https://support.apple.com/102445)

![Open Anyway, a drawing and not a screenshot](images/open-anyway.svg)

If macOS says that the app is **damaged**, download the DMG again.

### Signing in to the assistant

Codex and Claude Code sign in from the browser, with the **Sign in** button. Antigravity signs in
only from the Terminal: MyNotes shows the command to type. It cannot check that sign-in by
itself, so you know it works from the first answer. The assistant can be changed in **Settings**.

## Update from 0.4

1. Finish any recording and quit the old MyNotes with ⌘Q: closing its window is not enough.
2. Drag the new **MyNotes** into **Applications**. If the Mac asks, choose **Replace**: your work is
   not inside the app. Then open it.
3. It says which version it found and which one it needs. Press **Update now** and leave the
   window open.

Courses, lessons, recordings, Word files and the chosen assistant stay as they are. An update
never stops a recording: if one is running it asks you to retry later. If an update is
interrupted, the version you had stays in use until the new one has passed its checks.

An old app in another folder stays there: MyNotes names it and shows it in the Finder. Move it to
the Trash, or you may open it by mistake: it would offer to put its own version back.

## If something does not work

| What you see | What to do |
| --- | --- |
| Setup paused | Read the reason (network, disk space, permissions, a recording in progress), fix it, press **Retry**. |
| The assistant is not ready | **Settings → AI assistant**: sign in or update it, then **Check again**. |
| The microphone is off | **System Settings → Privacy & Security → Microphone**: turn on **MyNotes Capture**, then repeat the test and listen to it. |
| Something else | **Settings → Check setup** checks each part and says what is missing. **Copy report** leaves out personal folders and calendar links. |

## From the Terminal

Setup also adds the `mynotes` command. Open a new Terminal window, then:

```sh
mynotes doctor --json    # what is installed and what is missing
mynotes chat             # talk to the assistant about your courses
mynotes --help
```

[Command reference](GENERATION.md) · [Linux](LINUX.md) · [Release notes and rollback](UPDATES.md)
