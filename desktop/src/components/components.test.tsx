import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n";
import { IconButton } from "./Button";
import { Dialog } from "./Dialog";
import { ChoiceList } from "./ChoiceList";
import { ProgressBar } from "./ProgressBar";
import { RecordingCapsule } from "./RecordingCapsule";
import { Segmented } from "./Segmented";
import { Sheet } from "./Sheet";
import { StageStepper } from "./StageStepper";
import { StatusChip, knownStatuses } from "./StatusChip";
import { Stepper } from "./Stepper";
import { TagInput } from "./TagInput";
import { TextField } from "./TextField";
import { TOAST_MS, ToastRegion } from "./Toast";
import { Toggle } from "./Toggle";

describe("StatusChip", () => {
  it("maps every known status to a label, never the raw code", () => {
    for (const kind of ["notes", "transcription", "recording", "assistant"] as const) {
      for (const status of knownStatuses(kind)) {
        const { container, unmount } = render(<StatusChip kind={kind} status={status} />);
        expect(container.textContent).not.toBe("");
        expect(container.textContent).not.toContain(status);
        unmount();
      }
    }
  });

  it("falls back to a neutral label for unknown statuses", () => {
    render(<StatusChip kind="notes" status="SOMETHING_NEW" />);
    expect(screen.getByText("Status unknown")).toBeTruthy();
  });

  it("follows the language", () => {
    render(
      <I18nProvider lang="it">
        <StatusChip kind="notes" status="AWAITING_APPROVAL" />
      </I18nProvider>,
    );
    expect(screen.getByText("Da rivedere")).toBeTruthy();
  });
});

describe("inputs", () => {
  it("wires label, hint and error to a text field", () => {
    render(<TextField label="Course name" hint="As in your timetable." error="Add a name to continue." />);
    const input = screen.getByLabelText("Course name");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")?.split(" ")).toHaveLength(2);
    expect(screen.getByRole("alert").textContent).toContain("Add a name");
  });

  it("moves through a segmented control with arrow keys", async () => {
    function Harness() {
      const [value, setValue] = useState<"a" | "b" | "c">("a");
      return (
        <Segmented
          label="Detail"
          value={value}
          onChange={setValue}
          options={[
            { value: "a", label: "Concise" },
            { value: "b", label: "Clear" },
            { value: "c", label: "Detailed" },
          ]}
        />
      );
    }
    render(<Harness />);
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement?.textContent).toBe("Concise");
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Clear" }).getAttribute("aria-checked")).toBe("true");
    await user.keyboard("{End}");
    expect(screen.getByRole("radio", { name: "Detailed" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radiogroup", { name: "Detail" })).toBeTruthy();
  });

  it.each([
    ["ChoiceList", <ChoiceList key="list" label="Word" value="" onChange={() => {}} choices={[{ value: "a", label: "Old.docx", disabled: true }, { value: "b", label: "New.docx" }]} />],
    ["Segmented", <Segmented key="segmented" label="Word" value="" onChange={() => {}} options={[{ value: "a", label: "Old.docx", disabled: true }, { value: "b", label: "New.docx" }]} />],
  ])("lets the keyboard into a %s with nothing chosen", async (_name, control) => {
    render(control);
    await userEvent.setup().tab();
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "New.docx" }));
  });

  it("is a spinbutton with one tab stop and bounded values", async () => {
    function Harness() {
      const [value, setValue] = useState(4);
      return <Stepper label="Images per lesson" value={value} min={0} max={5} onChange={setValue} />;
    }
    render(<Harness />);
    const user = userEvent.setup();
    await user.tab();
    const spin = screen.getByRole("spinbutton", { name: "Images per lesson" });
    expect(document.activeElement).toBe(spin);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(spin.getAttribute("aria-valuenow")).toBe("5");
    await user.keyboard("{Home}");
    expect(spin.getAttribute("aria-valuenow")).toBe("0");
  });

  it("adds tags with Enter and removes the last with Backspace", async () => {
    function Harness() {
      const [tags, setTags] = useState<string[]>([]);
      return <TagInput label="Hard topics" value={tags} onChange={setTags} />;
    }
    render(<Harness />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Hard topics"), "Bayes{Enter}Regression{Enter}");
    expect(screen.getByRole("button", { name: "Remove Regression" })).toBeTruthy();
    await user.keyboard("{Backspace}");
    expect(screen.queryByRole("button", { name: "Remove Regression" })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove Bayes" })).toBeTruthy();
  });

  it("toggles a switch from its label", async () => {
    function Harness() {
      const [on, setOn] = useState(false);
      return <Toggle label="Review before updating Word" checked={on} onChange={setOn} />;
    }
    render(<Harness />);
    await userEvent.setup().click(screen.getByText("Review before updating Word"));
    expect(screen.getByRole("switch", { name: "Review before updating Word" }).getAttribute("aria-checked")).toBe("true");
  });
});

describe("feedback", () => {
  it("gives icon-only buttons an accessible name", () => {
    render(<IconButton label="More actions" icon={MoreHorizontal} />);
    expect(screen.getByRole("button", { name: "More actions" })).toBeTruthy();
  });

  it("reports determinate progress only", () => {
    render(<ProgressBar label="LibreOffice" value={212} max={300} valueText="212 / 300 MB" />);
    const bar = screen.getByRole("progressbar", { name: "LibreOffice" });
    expect(bar.getAttribute("aria-valuenow")).toBe("212");
    expect(bar.getAttribute("aria-valuetext")).toBe("212 / 300 MB");
  });

  it("marks the running stage and shows elapsed time, not percentages", () => {
    render(
      <StageStepper
        label="Notes"
        now={new Date("2026-11-26T10:00:00Z")}
        current="GENERATING"
        stages={[
          { id: "CHECKING", label: "Checking sources" },
          { id: "GENERATING", label: "Writing notes" },
          { id: "BUILDING_WORD", label: "Formatting Word" },
        ]}
        timings={{
          CHECKING: { startedAt: "2026-11-26T09:58:00Z", finishedAt: "2026-11-26T09:58:30Z" },
          GENERATING: { startedAt: "2026-11-26T09:58:30Z", finishedAt: null },
        }}
      />,
    );
    const current = screen.getByText("Writing notes").closest("li");
    expect(current?.getAttribute("aria-current")).toBe("step");
    expect(current?.textContent).toContain("01:30");
    expect(document.body.textContent).not.toContain("%");
  });
});

describe("RecordingCapsule", () => {
  it("announces its state, never the running clock", () => {
    const at = (elapsed: string) => <RecordingCapsule state={{ kind: "recording", elapsed, title: "Statistics · 5" }} />;
    const { rerender } = render(at("1:05"));
    const announced = screen.getByRole("status");
    expect(announced.textContent).toBe("Recording: Statistics · 5");
    rerender(at("1:06"));
    expect(screen.getByText("1:06").closest("[role=status], [aria-live]")).toBeNull();
    rerender(<RecordingCapsule state={{ kind: "saving" }} />);
    expect(announced.textContent).toBe("Saving audio…");
  });
});

describe("Toast", () => {
  it("keeps an error until the student closes it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const onDismiss = vi.fn();
      render(<ToastRegion toasts={[{ id: "a", message: "Couldn't save.", tone: "danger" }, { id: "b", message: "Saved.", tone: "success" }]} onDismiss={onDismiss} />);
      act(() => void vi.advanceTimersByTime(TOAST_MS * 10));
      expect(onDismiss.mock.calls).toEqual([["b"]]);
      await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getAllByRole("button", { name: "Dismiss" })[0] as HTMLElement);
      expect(onDismiss).toHaveBeenLastCalledWith("a");
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits while the student is on it, then leaves", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const onDismiss = vi.fn();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<ToastRegion toasts={[{ id: "a", message: "Lesson removed.", tone: "neutral", action: { label: "Undo", run: () => {} } }]} onDismiss={onDismiss} />);
      await user.hover(screen.getByRole("button", { name: "Undo" }));
      act(() => void vi.advanceTimersByTime(TOAST_MS * 2));
      expect(onDismiss).not.toHaveBeenCalled();
      await user.unhover(screen.getByText("Lesson removed."));
      act(() => screen.getByRole("button", { name: "Undo" }).focus());
      act(() => void vi.advanceTimersByTime(TOAST_MS * 2));
      expect(onDismiss).not.toHaveBeenCalled();
      act(() => screen.getByRole("button", { name: "Undo" }).blur());
      act(() => void vi.advanceTimersByTime(TOAST_MS));
      expect(onDismiss).toHaveBeenCalledWith("a");
    } finally {
      vi.useRealTimers();
    }
  });

  /** A modal makes everything outside it inert: a notice there can be neither read nor clicked. */
  const app = (sheet: boolean, dialog: boolean, run = () => {}) => (
    <I18nProvider lang="en">
      <Sheet open={sheet} onClose={() => {}} title="Notes">
        <Dialog open={dialog} onClose={() => {}} title="Sure?" />
      </Sheet>
      <ToastRegion toasts={[{ id: "a", message: "It could not start.", tone: "danger", action: { label: "Retry", run } }]} onDismiss={() => {}} />
    </I18nProvider>
  );
  const place = () => screen.getByText("It could not start.").closest("dialog")?.getAttribute("aria-labelledby") ?? null;
  const titled = (name: string) => screen.getByRole("heading", { name }).id;

  it("is in front of whatever dialog is open, and works there", async () => {
    const run = vi.fn();
    const { rerender } = render(app(false, false, run));
    expect(place()).toBeNull();
    rerender(app(true, false, run));
    expect(place()).toBe(titled("Notes"));
    rerender(app(true, true, run));
    expect(place()).toBe(titled("Sure?"));
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(run).toHaveBeenCalledOnce();
    rerender(app(true, false, run));
    expect(place()).toBe(titled("Notes"));
    // A dialog that goes away with its screen leaves the notice behind.
    rerender(app(false, false, run));
    expect(place()).toBeNull();
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });
});
