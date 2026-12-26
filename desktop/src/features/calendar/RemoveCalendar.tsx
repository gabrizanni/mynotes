import { Button, Dialog } from "../../components";
import { useT } from "../../i18n";

/** Asked wherever a calendar is taken out: its lessons stop being recorded. */
export function RemoveCalendar({ open, title, busy, onClose, onConfirm }: { open: boolean; title: string; busy: boolean; onClose: () => void; onConfirm: () => void }) {
  const t = useT();
  const c = t.settings.calendars;
  return (
    <Dialog
      open={open}
      role="alertdialog"
      dismissible={!busy}
      onClose={onClose}
      title={title}
      description={c.removeBody}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button variant="destructive" loading={busy} onClick={onConfirm}>
            {c.remove}
          </Button>
        </>
      }
    />
  );
}
