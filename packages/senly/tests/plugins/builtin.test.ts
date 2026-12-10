import { describe, expect, it } from "vitest";

import {
	betterAuth,
	cloudflare,
	discord,
	github,
	slack,
	splits,
} from "@/core/plugins/builtin";

describe("builtin plugins barrel", () => {
	it("exposes every plugin as a factory function", () => {
		for (const factory of [
			betterAuth,
			cloudflare,
			discord,
			github,
			slack,
			splits,
		]) {
			expect(factory).toBeInstanceOf(Function);
		}
	});

	it("builds a cloudflare tunnel plugin instance", () => {
		const plugin = cloudflare({});
		expect(plugin.id).toBe("tunnel");
		expect(plugin.init).toBeInstanceOf(Function);
		expect(plugin.endpoints).toBeInstanceOf(Function);
	});

	it("builds a splits plugin instance", () => {
		const plugin = splits();
		expect(plugin.id).toBe("splits");
		expect(plugin.version).toBe("1.0.0");
		expect(plugin.endpoints).toBeInstanceOf(Function);
		expect(plugin.jobs).toBeInstanceOf(Function);
		expect(plugin.hooks?.onPaymentSucceeded).toBeInstanceOf(Function);
		expect(plugin.hooks?.onRefundSucceeded).toBeInstanceOf(Function);
	});
});
