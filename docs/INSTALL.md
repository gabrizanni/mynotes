# Install, update, repair

[Italiano](INSTALL.it.md)

## What you need

- One of these computers:
  - a Mac with Apple Silicon (M1 or newer) and macOS 14 or later;
  - a PC with Windows 11 and an Intel or AMD processor (not ARM);
  - a 64-bit Linux PC, Intel or AMD: Ubuntu 24.04 is the one tried most.
- About 5 GB of free space the first time, 1 GB for an update. The first download is about 1 GB on a
  Mac and about 2 GB on Windows and Linux. On Windows the installer is about 110 MB; the rest comes at
  [the first start](#the-first-start).
- An AI assistant with its own subscription: Codex, Antigravity or Claude Code. A free Claude account
  does not include Claude Code. If the program of the assistant is missing, MyNotes helps you
  [install it](#install-the-assistant).

You do not need Python, Homebrew or Xcode. On Windows and Linux MyNotes is still on trial: it works,
but it has had little use on real computers.

## Download the right file

Open [Releases](https://github.com/gabrizanni/mynotes/releases) and take the version at the top, even if
it says *Pre-release*. Below its news, under **Assets**, download one file only:

| Your computer | The name of the file ends with |
| --- | --- |
| Mac | `.dmg` |
| Windows | `.exe` |
| Ubuntu, Debian, Linux Mint | `.deb` |
| Another Linux | `.AppImage` |

You do not need the `.sha256` files or **Source code**.

## First installation

### Mac

1. Open the `.dmg` and drag **MyNotes** into **Applications**.
2. Open MyNotes from **Applications**. The first time macOS blocks it: close the message.
3. Open **System Settings → Privacy & Security**, scroll down to the message about MyNotes and choose
   **Open Anyway**.

This happens because the app is not notarized by Apple. It is an exception for this app only: do not
turn off the protections of macOS. A Mac managed by a school or a company may not allow it.
[Apple's guide](https://support.apple.com/102445)

![Open Anyway, a drawing and not a screenshot](images/open-anyway.svg)

If macOS says that the app is **damaged**, download the DMG again.

#### Or from Terminal, with no messages

Open Terminal, paste this line and press Return:

```sh
curl -fsSL https://mynotes-student.vercel.app/mac.sh | sh
```

It downloads the latest version, checks that the file is the published one and puts MyNotes in Applications. macOS
asks nothing because this way it checks nothing: Apple has not verified MyNotes, you trust who makes it. You can
[read the script](../site/mac.sh) first.

### Windows

1. If the browser says that the file is not commonly downloaded, choose to **keep** it.
2. Open the `.exe` file from your **Downloads** folder.
3. If you see “Windows protected your PC”, press **More info**, then **Run anyway**.
4. Follow the installer. At the end MyNotes opens; later you find it in the Start menu.

The message appears because the installer is not signed: download it only from the page above. A PC
managed by a school or a company may not allow it.

### Linux

- **`.deb` file:** open your downloads folder, right-click an empty spot and choose **Open in
  Terminal**. Type `sudo apt install ./` and, right after it, the name of the file; then press Enter.
  The password you type does not show: that is normal.
- **`.AppImage` file:** right-click the file, open **Properties**, allow it to run as a program, then
  open it with a double click.

### The first start

Choose the language and the assistant. **Continue** starts the download; keep answering while it goes
on. MyNotes prepares by itself all it needs to record, transcribe and make the Word file.

If the network drops or you close the app, press **Retry**: it goes on from where it was.

**On Windows** this is when the speech model (1.6 GB) comes and, if the PC has no LibreOffice that works,
LibreOffice (0.4 GB). Meanwhile you can finish the setup and record. Without the model, recordings wait to become
text. Without LibreOffice your notes are written all the same, but nothing checks the layout of the Word file, and
slides made only of pictures cannot be read. If a download does not finish, the button to go on with it is in
**Today**, under **Finish setup**.

## Install the assistant

MyNotes writes the notes with a **separate program** of the assistant, installed with a command: its
app and website are not enough. When it does not find the program, it shows these steps, with a **Copy** button.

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

MyNotes looks for the program again by itself. If it still does not find it, close MyNotes completely
(on a Mac: ⌘Q; on Windows: right-click its icon near the clock, then **Quit MyNotes**) and open it again.

### Signing in to the assistant

Codex and Claude Code sign in from the browser, with the **Sign in** button. Antigravity signs in
only from the Terminal: MyNotes shows the command to type. It cannot check that sign-in by
itself, so you know it works from the first answer. The assistant can be changed in **Settings**.

## Update

From version 0.5.7, MyNotes tells you at the top of the window when a new version is out, and in a system
notification. **Update** downloads it and opens the installer. On Linux it opens the page of the release: download the
`.deb` or the AppImage there.
**Later** reminds you after a day, then after three, then every week; **Skip this version** stops the reminders for
that one. You can also look yourself: **Settings → General → Check for updates**.

The new version is installed over the one you have: do not uninstall anything. Courses, lessons,
recordings, Word files and the chosen assistant stay as they are.

1. Finish any recording and close MyNotes completely: closing its window is not enough. Mac: press ⌘Q.
   Linux: right-click its icon near the clock, then **Quit MyNotes**. Windows: the installer offers to close it.
2. [Download the file](#download-the-right-file) of the new version and install it as you did the first
   time. On a Mac, drag it into the folder where the old one is, or you end up with two, and choose **Replace**:
   your work is not inside the app.
3. Open MyNotes. If it says which version it found and which one it needs, press **Update now** and
   leave the window open.

An update never stops a recording: if one is running it asks you to retry later. On a Mac and on Linux,
if an update is interrupted, the version you had stays in use until the new one has passed its checks.

**If you had 0.4 on a Mac** and the old app is in another folder, it stays there: MyNotes names it and
shows it in the Finder. Move it to the Trash, or you may open it by mistake: it would offer to put its
own version back.

## Uninstall

Automatic recording adds a task that starts when you sign in to the computer.

- **Windows:** **Settings → Apps → Installed apps → MyNotes → Uninstall**. If MyNotes is open, it offers
  to close it. Uninstalling also removes that task, and the speech model and LibreOffice if MyNotes downloaded them.
- **Mac and Linux:** first turn off **Settings → Recording → Record scheduled lessons automatically**, which
  removes the task: deleting the app is not enough. Then quit MyNotes and move it to the Trash (Mac), or run
  `sudo apt remove my-notes` (`.deb` package) or delete the `.AppImage` file.

Courses, recordings and Word files stay on the computer: delete them by hand if you no longer need them.

## If something does not work

| What you see | What to do |
| --- | --- |
| Setup paused | Read the reason (network, disk space, permissions, a recording in progress), fix it, press **Retry**. |
| The assistant is not ready | **Settings → AI assistant**: sign in or update it, then **Check again**. |
| The microphone is off | Mac: **System Settings → Privacy & Security → Microphone**, turn on **MyNotes Capture**. Windows: **Settings → Privacy & security → Microphone**, turn on **Let desktop apps access your microphone** too. Then repeat the test and listen to it. |
| Something else | **Settings → Check setup** checks each part and says what is missing. **Copy report** leaves out personal folders and calendar links. |

## From the Terminal

Setup also adds the `mynotes` command. Open a new Terminal window, then:

```sh
mynotes doctor --json    # what is installed and what is missing
mynotes chat             # talk to the assistant about your courses
mynotes --help
```

[Command reference](GENERATION.md) · [Linux](LINUX.md) · [Release notes and rollback](UPDATES.md)
