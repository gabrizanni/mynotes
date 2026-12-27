/** How to get the assistant's command-line program, for somebody who never opened a terminal. */
export const install = {
  title: (name: string) => `Install ${name}`,
  updateTitle: (name: string) => `Update ${name}`,
  notTheApp: (name: string) => `The ${name} app and website are not enough: MyNotes uses a separate program, installed with a command.`,
  open: {
    mac: "Open Terminal: press ⌘ and the space bar, type Terminal and press Return.",
    windows: "Open PowerShell: press the Start key, type PowerShell and press Enter.",
    linux: "Open a terminal: press Ctrl+Alt+T, or look for Terminal among your apps.",
  },
  copyLine: "Copy this line:",
  copy: "Copy",
  copied: "Copied",
  copyFailed: "The line couldn't be copied: select it and copy it yourself.",
  paste: {
    mac: "Paste it in that window with ⌘V and press Return. Wait until it has finished.",
    windows: "Paste it in that window with Ctrl+V and press Enter. Wait until it has finished.",
    linux: "Paste it in that window with Ctrl+Shift+V and press Enter. Wait until it has finished. If it says that “curl” is not found, on Ubuntu or Debian first type sudo apt install curl; elsewhere install curl with the package manager of your system.",
  },
  newWindow: {
    mac: (command: string) => `Close that window, open a new one the same way, type ${command} and press Return.`,
    windows: (command: string) => `Close that window, open a new one the same way, type ${command} and press Enter.`,
    linux: (command: string) => `Close that window, open a new one the same way, type ${command} and press Enter.`,
  },
  write: {
    mac: (command: string) => `In that window, type ${command} and press Return.`,
    windows: (command: string) => `In that window, type ${command} and press Enter.`,
    linux: (command: string) => `In that window, type ${command} and press Enter.`,
  },
  choose: {
    agy: "Choose to sign in with Google, then finish in your browser.",
    codex: "Choose “Sign in with ChatGPT”, then finish in your browser.",
    claude: "Come back to MyNotes: when it finds Claude Code, a “Sign in” button appears. Press it, then finish in your browser.",
  },
  inBrowser: {
    agy: "In the browser, sign in with your Google account.",
    codex: "In the browser, sign in with your ChatGPT account.",
    claude: "In the browser, sign in with the Claude account that has your subscription.",
  },
  looking: "MyNotes looks again by itself every few seconds.",
  stillMissing: {
    mac: "Finished and it still doesn't find it? Close MyNotes completely (⌘Q) and open it again.",
    windows: "Finished and it still doesn't find it? Close MyNotes completely (right-click its icon near the clock, then Quit MyNotes) and open it again.",
    linux: "Finished and it still doesn't find it? Close MyNotes completely (Quit MyNotes, from its icon) and open it again.",
  },
  page: "Not working? Open the official page",
  signInUnchecked: "You sign in just once, with a command. MyNotes can't check it: if it is missing, it tells you at the first message.",
  howToSignIn: "How to sign in",
};
