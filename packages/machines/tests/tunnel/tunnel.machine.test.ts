import { describe, expect, it } from "vitest";

import {
	createTunnelTracker,
	type TunnelEvent,
} from "../../src/tunnel/tunnel.machine.js";

const connection = {
	url: "https://senly.myapp.dev",
	workerName: "senly-app",
	hostname: "senly.myapp.dev",
};

const statusAfter = (...events: TunnelEvent[]) => {
	const tracker = createTunnelTracker();
	for (const event of events) tracker.send(event);
	return tracker.status();
};

describe("tunnelMachine", () => {
	it("reports disabled until the tunnel starts", () => {
		expect(statusAfter()).toEqual({ state: "disabled" });
		expect(statusAfter({ type: "CONNECTED", connection })).toEqual({
			state: "disabled",
		});
	});

	it("connects, drops back to connecting, and reconnects", () => {
		expect(statusAfter({ type: "START" })).toEqual({ state: "connecting" });
		expect(
			statusAfter({ type: "START" }, { type: "CONNECTED", connection }),
		).toEqual({ state: "connected", ...connection });
		expect(
			statusAfter(
				{ type: "START" },
				{ type: "CONNECTED", connection },
				{ type: "DISCONNECTED" },
			),
		).toEqual({ state: "connecting" });
	});

	it("reports the failure message when connecting fails", () => {
		expect(
			statusAfter({ type: "START" }, { type: "FAILED", message: "timed out" }),
		).toEqual({ state: "error", message: "timed out" });
	});

	it("recovers from error when a late connection registers", () => {
		expect(
			statusAfter(
				{ type: "START" },
				{ type: "FAILED", message: "timed out" },
				{ type: "CONNECTED", connection },
			),
		).toEqual({ state: "connected", ...connection });
	});

	it("goes back to connecting when a failed connector restarts", () => {
		expect(
			statusAfter(
				{ type: "START" },
				{ type: "FAILED", message: "timed out" },
				{ type: "DISCONNECTED" },
			),
		).toEqual({ state: "connecting" });
	});

	it("ignores a failure once connected", () => {
		expect(
			statusAfter(
				{ type: "START" },
				{ type: "CONNECTED", connection },
				{ type: "FAILED", message: "late" },
			),
		).toEqual({ state: "connected", ...connection });
	});

	it("connects again when the tunnel restarts from any state", () => {
		expect(
			statusAfter(
				{ type: "START" },
				{ type: "CONNECTED", connection },
				{ type: "START" },
			),
		).toEqual({ state: "connecting" });
		expect(
			statusAfter(
				{ type: "START" },
				{ type: "FAILED", message: "timed out" },
				{ type: "START" },
			),
		).toEqual({ state: "connecting" });
		expect(statusAfter({ type: "START" }, { type: "START" })).toEqual({
			state: "connecting",
		});
	});
});
