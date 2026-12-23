/** Saving a course, and which agent a course's work goes to. */
import type { RpcClient } from "./client";
import { RpcCode, RpcError } from "./errors";
import type { Config, MethodParams } from "./schema";

/** What `course.link` can ask about: `ambiguities` lists each role's candidates. */
export type SelectionRole = "notes_file" | "personal_notes" | "recordings";

const SELECTION_PARAM: Readonly<Record<SelectionRole, "notesFile" | "notes" | "recordings">> = {
  notes_file: "notesFile",
  personal_notes: "notes",
  recordings: "recordings",
};

export function isSelectionRole(role: string): role is SelectionRole {
  return Object.hasOwn(SELECTION_PARAM, role);
}

/**
 * Every choice made so far, as `course.link` takes them: it remembers none between two calls, and
 * asks again (NEEDS_SELECTION) for one that is left out.
 */
export function selectionParams(choices: Readonly<Partial<Record<SelectionRole, string>>>): Pick<MethodParams<"course.link">, "notesFile" | "notes" | "recordings"> {
  return Object.fromEntries(Object.entries(choices).flatMap(([role, value]) => (isSelectionRole(role) && value ? [[SELECTION_PARAM[role], value]] : [])));
}

/**
 * `changed`: someone else (another window, the CLI, the assistant) saved this course after
 * `revision` was read. The engine wrote nothing: read the configuration again before retrying.
 */
export type CourseSave = "saved" | "changed";

/** The revision to save against; read it together with the record it belongs to. */
export function courseRevision(config: Config | null, code: string): string | undefined {
  return config?.courseRevisions?.[code];
}

/** The one way the app edits a course: always against the revision the edit started from. */
export async function saveCourse(rpc: RpcClient, code: string, course: Record<string, unknown>, revision: string | undefined): Promise<CourseSave> {
  try {
    await rpc.call("course.edit", { code, course, expectedRevision: revision });
    return "saved";
  } catch (error) {
    if (error instanceof RpcError && error.code === RpcCode.CliError && error.message.startsWith("COURSE_CONFLICT:")) return "changed";
    throw error;
  }
}

/** The agent chosen for one activity (models.resolve_role_selection): its own, else the default. */
export function roleProvider(config: Config | null, role: "chat" | "notes"): string | null {
  return config?.providers?.roles?.[role]?.provider ?? config?.providers?.default ?? null;
}
