/**
 * Getting an assistant's command-line program and signing in to it, step by step, for somebody who never opened a
 * terminal. The page and the line to paste come from the engine (`provider.status`). Nothing is downloaded or run here.
 */
import { Check, Copy, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../components";
import { useT } from "../i18n";
import { isTauriRuntime } from "../rpc/transports/tauri";
import styles from "./AssistantGuide.module.css";
import { copyText } from "./lesson/platform";
import type { Provider } from "./onboarding/model";
import { osFamily } from "./onboarding/platform";

/** In the app, Rust opens the page in the browser (https, known hosts); the preview uses a tab. */
function openPage(url: string) {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  void import("../rpc/native").then(({ openExternal }) => openExternal(url)).catch(() => undefined);
}

function CommandLine({ command }: { command: string }) {
  const t = useT();
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (copied !== true) return undefined;
    const timer = setTimeout(() => setCopied(null), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <>
      <div className={styles.command}>
        <code>{command}</code>
        <Button size="sm" variant="outline" icon={copied ? Check : Copy} onClick={() => void copyText(command).then(setCopied)}>
          {copied ? t.install.copied : t.install.copy}
        </Button>
      </div>
      {copied === false && (
        <p className={styles.note} role="status">
          {t.install.copyFailed}
        </p>
      )}
    </>
  );
}

export interface AssistantGuideProps {
  /** Its id is also the word to type to start it. */
  provider: Provider;
  name: string;
  /** The program is not there, is too old, or is there and is signed in to by hand. */
  task: "install" | "update" | "signIn";
  /** `install_url` and, for the task, `install_command` or `update_command` of `provider.status`. Without a line, the page. */
  url?: string | null | undefined;
  command?: string | null | undefined;
}

export function AssistantGuide({ provider, name, task, url, command }: AssistantGuideProps) {
  const t = useT();
  const i = t.install;
  const os = osFamily();
  const getting = task !== "signIn";
  return (
    <div className={styles.guide}>
      {getting && <p className={styles.lead}>{i.notTheApp(name)}</p>}
      {(!getting || command) && (
        <ol className={styles.steps}>
          <li>{i.open[os]}</li>
          {getting && command && (
            <>
              <li>
                {i.copyLine}
                <CommandLine command={command} />
              </li>
              <li>{i.paste[os]}</li>
            </>
          )}
          {task !== "update" && (
            <>
              {/* A new terminal may not find `claude` (its installer leaves the PATH as it is); MyNotes does, and signs in by itself. */}
              {provider !== "claude" && <li>{getting ? i.newWindow[os](provider) : i.write[os](provider)}</li>}
              <li>{i.choose[provider]}</li>
            </>
          )}
        </ol>
      )}
      {getting && (
        <>
          <p className={styles.note}>
            {i.looking} {task === "install" && i.stillMissing[os]}
          </p>
          {url && (
            <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => openPage(url)}>
              {i.page}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
