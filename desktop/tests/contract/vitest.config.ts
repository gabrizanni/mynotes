import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Contract tests start the real `mynotes serve` (see serve.contract.test.ts): Node environment,
// one file at a time, generous timeouts for the first `uv run` sync.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    include: ["tests/contract/**/*.test.{ts,tsx}"],
    root: new URL("../..", import.meta.url).pathname,
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 240_000,
  },
});
