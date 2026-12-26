import { Button, Dialog } from "../../../components";
import { useT } from "../../../i18n";

/** Stopping an agent half-way may lose what it wrote and cost it again: asked wherever notes can be stopped. */
export function StopNotes({ open, assistant, onClose, onStop }: { open: boolean; assistant: string; onClose: () => void; onStop: () => void }) {
  const g = useT().lesson.generate;
  return (
    <Dialog
      open={open}
      role="alertdialog"
      onClose={onClose}
      title={g.stopTitle}
      description={g.stopBody(assistant)}
      footer={
        <>
          <Button variant="ghost" onClick={onStop}>
            {g.stop}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {g.stopKeep}
          </Button>
        </>
      }
    />
  );
}
