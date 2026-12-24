import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Banner, ChoiceList, Icon } from "../../../components";
import { useI18n } from "../../../i18n";
import { useActions, useRpc } from "../../../state";
import { linkedWord, linkedWordWords } from "../../courses/linkedWord";
import { PublicationChoice } from "../../courses/PublicationMode";
import { useWhy } from "../../useWhy";
import { useOnboarding } from "../controller";
import { baseName, folderOf, hasChanges, linkParams, shortFolder, wordChoices } from "../files";
import styles from "../Onboarding.module.css";
import { pickDocument } from "../platform";
import { StepLayout } from "../StepLayout";
import { useCourseFiles, useLinkCheck } from "../useCourseFiles";
import { FileChoices } from "./FileChoices";

/** 9 · Where MyNotes writes, and when. The whole of both pages is linked here, in one call. */
export function WordStep() {
  const { t, lang } = useI18n();
  const why = useWhy();
  const rpc = useRpc();
  const actions = useActions();
  const { flow, complete } = useOnboarding();
  const { draft, set, context, check } = useCourseFiles("word");
  const chosen = useLinkCheck(() => (draft.word ? linkParams(draft, context) : null), `${draft.path}\n${draft.word ?? ""}`);
  const w = t.onboarding.word;
  const { found, files, added } = context;
  const copies = (found?.copies.length ?? 0) > 0;
  const documents = wordChoices(draft, context);
  const [wants, setWants] = useState(false);
  const existing = copies || wants || Boolean(draft.word);
  const [tried, setTried] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const problems = useRef<HTMLDivElement>(null);

  // Without a choice: the Word the course has already, or the one that will be born.
  const now = check.data ? linkedWord(check.data) : null;
  const has = !added && now !== null && now.status !== "NOT_YET" && !copies;
  const newWord = (now?.status === "NOT_YET" ? check.data?.course_word?.path : null) || files.newWord;
  const word = chosen.data ? linkedWord(chosen.data) : null;
  // The Word the notes will go in, if it is open: looked at again when the student comes back from closing it.
  const [open, look] = draft.word ? [word?.open && word.name, chosen.look] : [!existing && now?.open && now.name, check.look];
  useEffect(() => {
    if (!open) return;
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [open, look]);

  const pick = (path: string | undefined) => {
    setTried(false);
    setFailed(null);
    set({ word: path });
  };
  const choose = async () => {
    const path = await pickDocument(w.choose, ["docx"]);
    if (path) pick(path);
  };
  const setTarget = (target: "new" | "existing") => {
    setWants(target === "existing");
    pick(undefined);
  };
  // Only one: it is most likely the one, and it is there to see. The folder may still be being read when the student asks for it.
  const only = wants && !draft.word && documents.length === 1 ? documents[0] : undefined;
  useEffect(() => {
    if (only) set({ word: only });
  }, [only, set]);

  const failure = failed ?? (chosen.error ? why(chosen.error, w.unusable) : check.error ? why(check.error, t.onboarding.files.problem) : null);
  const missing = existing && !draft.word ? (copies ? w.needsCopy : w.needsWord) : null;
  const problem = failure ?? (tried ? missing : null);
  const loading = check.loading || chosen.loading;

  const connect = async () => {
    setTried(true);
    setFailed(null);
    if (missing || chosen.error || check.error) {
      if (chosen.error) chosen.again();
      if (check.error) check.again();
      setTimeout(() => problems.current?.scrollIntoView?.({ block: "nearest" }));
      return;
    }
    const params = hasChanges(draft, context) ? linkParams(draft, context) : null;
    if (!params) {
      complete("word");
      return;
    }
    setConnecting(true);
    try {
      if (draft.word) {
        // Moved since it was chosen: the engine would begin an empty one in its place.
        const { data } = await rpc.call("course.link", { ...params, dryRun: true });
        const status = linkedWord(data)?.status;
        if (status === "NOT_YET" || status === "MISSING") {
          setFailed(w.gone(baseName(draft.word)));
          return;
        }
      }
      await rpc.call("course.link", { ...params, publicationMode: draft.reviewFirst ? "review" : "automatic" });
      await Promise.all([actions.config.refresh(), actions.library.refresh()]);
      complete("word");
    } catch (error) {
      setFailed(why(error, w.linkFailed));
    } finally {
      setConnecting(false);
    }
  };

  return (
    <StepLayout title={t.onboarding.steps.word} lede={w.lede} primary={{ label: flow === "course" ? t.onboarding.newCourse.finish : t.common.continue, onSelect: () => void connect(), loading: loading || connecting }} escapeBack={!connecting}>
      <section className={styles.part} aria-label={w.where}>
        {!copies && (
          <ChoiceList
            label={w.where}
            choices={[
              has && now
                ? { value: "new", label: w.current, description: linkedWordWords(t, lang, now) }
                : { value: "new", label: w.fresh.title, description: newWord ? w.fresh.body(baseName(newWord), shortFolder(folderOf(newWord))) : w.fresh.plain },
              { value: "existing", label: w.existing.title, description: w.existing.body },
            ]}
            value={existing ? "existing" : "new"}
            onChange={setTarget}
          />
        )}
        {existing && (
          <>
            {documents.length === 0 && !draft.word && draft.path && !check.loading && <p className={styles.note}>{w.noneFound}</p>}
            <FileChoices
              label={copies ? w.copies : w.which}
              files={documents}
              folder={draft.path}
              value={draft.word ?? null}
              onChange={pick}
              other={{ label: documents.length > 0 || draft.word ? w.other : w.choose, onSelect: () => void choose() }}
            />
            {draft.word && (
              <p className={styles.note} role="status">
                {chosen.loading ? (
                  <>
                    <Icon icon={LoaderCircle} size={16} className={styles.spin} />
                    {w.checking}
                  </>
                ) : (
                  word && linkedWordWords(t, lang, word)
                )}
              </p>
            )}
          </>
        )}
        {open && <Banner tone="warning">{t.courses.files.wordOpen(open)}</Banner>}
      </section>

      <PublicationChoice value={draft.reviewFirst ? "first" : "now"} onChange={(mode) => set({ reviewFirst: mode === "first" })} />

      <div ref={problems}>{problem && <Banner tone="danger">{problem}</Banner>}</div>
    </StepLayout>
  );
}
