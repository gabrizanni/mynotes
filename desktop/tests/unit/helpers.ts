import { createRpcClient, type RpcClient } from "../../src/rpc/client";
import type { Transport } from "../../src/rpc/transport";
import { createMockTransport } from "../../src/rpc/transports/mock";
import { createAppStore, initialAppState, type AppStore } from "../../src/state";

const fixtures = import.meta.glob<unknown>("../fixtures/rpc/*.json", { eager: true, import: "default" });

/** Answers a method in place of the mock; `undefined` leaves the mock's own. Throw to refuse. */
export type Answers = Readonly<Record<string, (params: unknown) => unknown>>;

export interface MockAppOptions {
  simulate?: boolean;
  now?: Date;
  /**
   * What the server answers, below the client: its checks (schemas, rpc/outcome.ts) still apply,
   * unlike with a spy on `rpc.call`.
   */
  answers?: Answers;
  /** Fixtures of this test alone, by file name without `.json` (`job.list@approval`, `notes.publish.result`). */
  fixtures?: Readonly<Record<string, unknown>>;
}

function answeredBy(transport: Transport, answers: Answers): Transport {
  return {
    ...transport,
    async request(method, params) {
      const answer = await answers[method]?.(params);
      return answer === undefined ? transport.request(method, params) : answer;
    },
  };
}

/** A store fed by the fixture mock, frozen (no timers) unless `simulate` is set. */
export function mockApp(scenario = "default", options: MockAppOptions = {}): { app: AppStore; rpc: RpcClient } {
  const now = options.now ?? new Date("2026-11-26T09:42:00Z");
  const own = Object.fromEntries(Object.entries(options.fixtures ?? {}).map(([name, value]) => [`../fixtures/rpc/${name}.json`, value]));
  const transport = createMockTransport({ scenario, simulate: options.simulate ?? false, latencyMs: 0, stageMs: 10, now: () => now, modules: { ...fixtures, ...own } });
  const rpc = createRpcClient(options.answers ? answeredBy(transport, options.answers) : transport);
  return { app: createAppStore(rpc, initialAppState()), rpc };
}

export async function loadAll(app: AppStore): Promise<void> {
  const { capture, queue, library, config, jobs } = app.actions;
  await Promise.all([capture.refresh(), queue.refresh(), library.refresh(), config.refresh(), jobs.refresh()]);
}
