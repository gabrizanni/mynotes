import { describe, expect, it } from "vitest";

import type { CaptureDashboard } from "./index";
import { failedAttempt } from "./recorder";

const attempt = (id: string, status: string, actualStart: string) => ({ id, status, actualStart, event: { id: "e1", title: "Statistics" } });
const board = (...sessions: unknown[]) => ({ running: true, runtime: { sessions } }) as unknown as CaptureDashboard;

describe("the attempts at one lesson", () => {
  // As every recorder writes them.
  const newestFirst = (last: string, before: string) => board(attempt("s2", last, "2026-11-26T08:20:00Z"), attempt("s1", before, "2026-11-26T08:00:00Z"));

  it("one that failed is over when the next one worked", () => {
    expect(failedAttempt(["e1"], newestFirst("COMPLETED", "FAILED"))).toBeNull();
  });

  it("the last one says why it failed", () => {
    expect(failedAttempt(["e1"], newestFirst("FAILED", "INTERRUPTED"))?.id).toBe("s2");
    expect(failedAttempt(["e2"], newestFirst("FAILED", "INTERRUPTED"))).toBeNull();
  });
});
