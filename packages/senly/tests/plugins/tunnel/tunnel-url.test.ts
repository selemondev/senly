import { describe, expect, it } from "vitest";

import { trackTunnelURL } from "@/core/plugins/tunnel/tunnel-url";
import { createRuntimeEvents } from "@/core/runtime/events";

describe("trackTunnelURL", () => {
	it("stores the URL on tunnel.connected and clears it on tunnel.disconnected", () => {
		const ctx = { runtimeEvents: createRuntimeEvents(), tunnelURL: "" };
		trackTunnelURL(ctx);

		ctx.runtimeEvents.emit({
			type: "tunnel.connected",
			data: { url: "https://senly.myapp.dev" },
		});
		expect(ctx.tunnelURL).toBe("https://senly.myapp.dev");

		ctx.runtimeEvents.emit({
			type: "tunnel.disconnected",
			data: { url: "https://senly.myapp.dev", retryInMs: 1_000 },
		});
		expect(ctx.tunnelURL).toBe("");

		ctx.runtimeEvents.emit({
			type: "tunnel.connected",
			data: { url: "https://senly.myapp.dev" },
		});
		expect(ctx.tunnelURL).toBe("https://senly.myapp.dev");
	});
});
