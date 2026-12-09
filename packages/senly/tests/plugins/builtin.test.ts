import { describe, expect, it } from "vitest";

import {
	betterAuth,
	cloudflare,
	discord,
	github,
	slack,
} from "@/core/plugins/builtin";

describe("builtin plugins barrel", () => {
	it("exposes every plugin as a factory function", () => {
		for (const factory of [betterAuth, cloudflare, discord, github, slack]) {
			expect(factory).toBeInstanceOf(Function);
		}
	});

	it("builds a cloudflare tunnel plugin instance", () => {
		const plugin = cloudflare({});
		expect(plugin.id).toBe("tunnel");
		expect(plugin.init).toBeInstanceOf(Function);
		expect(plugin.endpoints).toBeInstanceOf(Function);
	});
});
