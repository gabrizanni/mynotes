import { FilePlus } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button, ChoiceList } from "../../../components";
import { useT } from "../../../i18n";
import { baseName, folderOf, shortFolder } from "../files";
import styles from "../Onboarding.module.css";

const SHOWN = 4;

export interface FileChoicesProps {
  label: string;
  hideLabel?: boolean;
  /** Choices that are not a file, before the files. */
  first?: ReadonlyArray<{ value: string; label: string; description?: ReactNode }>;
  files: readonly string[];
  /** The course folder: only a file inside another one says where it is. */
  folder: string;
  value: string | null;
  onChange: (value: string) => void;
  /** The native dialog, for a file that is not listed. */
  other: { label: string; onSelect: () => void } | null;
}

/** One file among the ones found, or another. A long list opens only when asked. */
export function FileChoices({ label, hideLabel, first = [], files, folder, value, onChange, other }: FileChoicesProps) {
  const t = useT();
  const [all, setAll] = useState(false);
  const special = first.some((choice) => choice.value === value);
  const known = value && !special && !files.includes(value) ? [value, ...files] : files;
  const visible = all ? known : known.filter((path, index) => index < SHOWN || path === value);
  const hidden = known.length - visible.length;
  const choices = [
    ...first,
    ...visible.map((path) => {
      const place = folderOf(path);
      return { value: path, label: baseName(path), ...(place && place !== folder ? { description: shortFolder(place) } : {}) };
    }),
  ];
  return (
    <div className={styles.choices}>
      {choices.length > 0 && <ChoiceList label={label} hideLabel={hideLabel} choices={choices} value={value ?? ""} onChange={onChange} />}
      {(hidden > 0 || other) && (
        <div className={styles.choicesMore}>
          {other && (
            <Button variant="soft" size="sm" icon={FilePlus} onClick={other.onSelect}>
              {other.label}
            </Button>
          )}
          {hidden > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
              {t.onboarding.files.more(hidden)}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
