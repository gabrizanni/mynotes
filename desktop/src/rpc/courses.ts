/** Saving a course, and which agent a course's work goes to. */
import type { RpcClient } from "./client";
import { RpcCode, RpcError } from "./errors";
import type { Config } from "./schema";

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
    const { exitCode } = await rpc.call("course.edit", { code, course, expectedRevision: revision });
    if (exitCode !== 0) throw new RpcError("course.edit", RpcCode.CliError, "The course was not saved");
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
