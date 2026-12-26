import { FileText, FolderOpen, Settings } from "lucide-react";

import { Menu, type MenuItem } from "../../components";
import { useT } from "../../i18n";
import { courseWord } from "../../rpc/lessons";
import { shallowEqual, useActions, useAppState } from "../../state";
import { useOpenFile } from "../lesson/useOpenFile";
import { courseFolder } from "./model";

/** The ⋯ next to the name of a course, on its page and in the sidebar: its settings, its Word, its folder. */
export function CourseMenu({ code, name, size = "md" }: { code: string; name: string; size?: "md" | "sm" }) {
  const m = useT().courses.menu;
  const actions = useActions();
  const { openFile, openWord } = useOpenFile();
  const { config, library, jobs } = useAppState((state) => ({ config: state.config.config, library: state.library.library, jobs: state.jobs.byId }), shallowEqual);
  const word = courseWord(code, { config, library, jobs: Object.values(jobs) });
  const folder = courseFolder(config, code);

  // What is not there is not offered.
  const items: MenuItem[] = [
    { id: "settings", label: m.settings, icon: Settings, onSelect: () => actions.ui.navigate({ name: "course", code, tab: "general" }) },
    ...(word.path ? [{ id: "word", label: m.word, icon: FileText, onSelect: () => openWord(word) }] : []),
    // Shown in the file manager: the app opens files, never folders (src-tauri/src/paths.rs).
    ...(folder ? [{ id: "folder", label: m.folder, icon: FolderOpen, onSelect: () => void openFile(folder, true) }] : []),
  ];

  return <Menu trigger="icon" floating label={m.label(name)} items={items} size={size} />;
}
