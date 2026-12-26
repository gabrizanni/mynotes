import { useCallback, useEffect, useState } from "react";

import type { CourseLink } from "../../rpc";
import { shallowEqual, useAppState, useRpc } from "../../state";
import { useOnboarding } from "./controller";
import { courseFiles, foundIn, linkParams, recordingPlaces, recordingsOf, type FilesContext, type FilesDraft, type LinkParams } from "./files";

export interface LinkCheck {
  /** The last answer about this same folder: it stays while a new one is on its way. */
  data: CourseLink | null;
  loading: boolean;
  error: unknown;
  /** Asks the same thing once more: what kept the folder from being read may be over. */
  again: () => void;
  /** The same, without a word: the last answer stays until the new one. */
  look: () => void;
}

/** What `course.link` would do, asked again at every change. It writes nothing. */
export function useLinkCheck(next: (data: CourseLink | null) => LinkParams | null, folder: string): LinkCheck {
  const rpc = useRpc();
  const [state, setState] = useState<{ asked: string | null; folder: string; data: CourseLink | null; error: unknown }>({ asked: null, folder, data: null, error: null });
  const [tries, setTries] = useState(0);
  const look = useCallback(() => setTries((count) => count + 1), []);
  const again = useCallback(() => {
    setState((before) => ({ ...before, asked: null, error: null }));
    look();
  }, [look]);
  const data = state.folder === folder ? state.data : null;
  const params = next(data);
  const asked = params ? JSON.stringify(params) : null;
  useEffect(() => {
    if (!asked) return;
    let current = true;
    rpc.call("course.link", { ...(JSON.parse(asked) as LinkParams), dryRun: true }).then(
      (answer) => {
        if (current) setState({ asked, folder, data: answer.data, error: null });
      },
      (error: unknown) => {
        if (current) setState((before) => ({ asked, folder, data: before.folder === folder ? before.data : null, error }));
      },
    );
    return () => {
      current = false;
    };
  }, [rpc, asked, folder, tries]);
  const answered = state.asked === asked;
  return { data: asked ? data : null, loading: asked !== null && !answered, error: asked !== null && answered ? state.error : null, again, look };
}

/** The choices of the two pages about files, and what is in the folders they name. */
export function useCourseFiles(page: "files" | "word"): { draft: FilesDraft; set: (patch: Partial<FilesDraft>) => void; context: FilesContext; check: LinkCheck } {
  const { record, update, courseCode } = useOnboarding();
  const { config, dashboard } = useAppState((state) => ({ config: state.config.config, dashboard: state.capture.dashboard }), shallowEqual);
  const code = courseCode ?? "";
  const files = courseFiles(config?.courses?.find((course) => course.code === code));
  const places = recordingPlaces(config, dashboard, code);
  const added = record.course !== null;
  const draft: FilesDraft = record.folder ?? { path: "", reviewFirst: files.review };
  const about = (data: CourseLink | null): FilesContext => ({ code, files, places, added, found: data ? foundIn(data) : null });

  // Nothing chosen for a course just added: there is nothing to look at. One that was there can have a Word already.
  const needed = draft.path !== "" || recordingsOf(draft, { files, places, found: null }) !== "" || Boolean(draft.notes) || (page === "word" && !added);
  const { word: _word, ...withoutWord } = draft;
  const check = useLinkCheck((data) => (needed && code ? linkParams(withoutWord, about(data)) : null), draft.path);
  return {
    draft,
    set: (patch) => update((current) => ({ ...current, folder: { ...draft, ...patch } })),
    context: about(check.data),
    check,
  };
}
