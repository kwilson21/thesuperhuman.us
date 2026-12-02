// The scheduled handler (src/worker.ts) and its work (src/server/market-refresh-job.ts): the handler runs the refresh at
// actual execution time, and the job never rejects, logging a store failure with its fixed line. The Worker's fetch is
// Astro's own handler, which every page the screenshot and end-to-end runs load goes through.
import { afterEach, describe, expect, it, vi } from "vitest";
import { onScheduled, runScheduledRefresh } from "~/server/market-refresh-job";
import { partial } from "../helpers/doubles";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the scheduled job", () => {
	it("resolves when the store fails, and logs only its fixed line", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});

		const failingDb = partial<D1Database>({
			prepare: () => {
				throw new Error("D1 is down");
			},
		});

		await expect(
			runScheduledRefresh(
				partial<Env>({ MUSIC_DB: failingDb, AI: partial<Ai>({}) }),
				"2026-11-23T07:23:00.000Z",
			),
		).resolves.toBeUndefined();
		expect(error.mock.calls).toEqual([
			[
				"scheduled market refresh: the store failed; the next daily check tries again.",
			],
		]);
	});

	it("does nothing but log when the store or the AI binding is missing", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});

		await runScheduledRefresh(partial<Env>({}), "2026-11-23T07:23:00.000Z");

		expect(error).toHaveBeenCalledTimes(1);
	});
});

describe("the Worker's scheduled handler", () => {
	it("runs the refresh at actual execution time and keeps it running past the handler's return", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-11-23T07:23:05.000Z"));

		try {
			const running = Promise.resolve();
			const refresh = vi.fn(() => running);
			const waitUntil = vi.fn();
			const env = partial<Env>({});

			onScheduled(refresh)(
				partial<ScheduledController>({
					scheduledTime: Date.parse("2026-11-23T07:23:00.000Z"),
				}),
				env,
				partial<ExecutionContext>({ waitUntil }),
			);

			expect(refresh).toHaveBeenCalledWith(env, "2026-11-23T07:23:05.000Z");
			expect(waitUntil).toHaveBeenCalledWith(running);
		} finally {
			vi.useRealTimers();
		}
	});
});
