import { createServer } from "node:net";

import { describe, expect, it } from "vitest";

import {
	PORT_RANGE_MAX,
	PORT_RANGE_MIN,
	StudioPortError,
	pickFreePort,
} from "../src/server/ports";

const occupyPort = (port: number): Promise<{ close(): Promise<void> }> => {
	const { promise, resolve, reject } = Promise.withResolvers<{
		close(): Promise<void>;
	}>();
	const server = createServer();
	server.once("error", reject);
	const release = (): Promise<void> => {
		const { promise: closed, resolve: done } = Promise.withResolvers<void>();
		server.close(() => done());
		return closed;
	};
	server.listen(port, "127.0.0.1", () => resolve({ close: release }));
	return promise;
};

describe("pickFreePort", () => {
	it("returns the first free port in the range", async () => {
		const port = await pickFreePort();
		expect(port).toBeGreaterThanOrEqual(PORT_RANGE_MIN);
		expect(port).toBeLessThanOrEqual(PORT_RANGE_MAX);
	});

	it("skips an occupied port", async () => {
		const first = await pickFreePort();
		const blocker = await occupyPort(first);
		try {
			const next = await pickFreePort();
			expect(next).not.toBe(first);
		} finally {
			await blocker.close();
		}
	});

	it("throws when a preferred out-of-range port is given", async () => {
		await expect(pickFreePort(70000)).rejects.toThrowError(StudioPortError);
	});
});
