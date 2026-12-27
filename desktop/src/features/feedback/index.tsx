import { Megaphone } from "lucide-react";
import { useState } from "react";

import { Button, IconButton } from "../../components";
import { useT } from "../../i18n";
import { FeedbackDialog } from "./FeedbackDialog";

export { FeedbackDialog };

/** For the windows without the sidebar: the first setup, a new course, and (`named`) the message that MyNotes cannot work. */
export function FeedbackButton({ named = false }: { named?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      {named ? (
        <Button variant="ghost" size="sm" icon={Megaphone} onClick={() => setOpen(true)}>
          {t.feedback.label}
        </Button>
      ) : (
        <IconButton label={t.feedback.label} icon={Megaphone} size="sm" onClick={() => setOpen(true)} />
      )}
      {open && <FeedbackDialog onClose={() => setOpen(false)} />}
    </>
  );
}
