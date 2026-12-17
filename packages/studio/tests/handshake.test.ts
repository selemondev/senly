import { describe, expect, it } from "vitest";

import { buildHandshake, resolveEnvironment } from "../src/server/handshake";

describe("resolveEnvironment", () => {
	it("recognises the three environments node actually sets", () => {
		expect(resolveEnvironment("development")).toBe("development");
		expect(resolveEnvironment("test")).toBe("test");
		expect(resolveEnvironment("production")).toBe("production");
	});

	it("treats a NODE_ENV with surrounding whitespace as unknown", () => {
		expect(resolveEnvironment("development ")).toBe("unknown");
		expect(resolveEnvironment(" production")).toBe("unknown");
	});

	it("treats dev as development", () => {
		expect(resolveEnvironment("dev")).toBe("development");
	});

	it("treats an absent or blank NODE_ENV as unknown", () => {
		expect(resolveEnvironment(undefined)).toBe("unknown");
		expect(resolveEnvironment("")).toBe("unknown");
		expect(resolveEnvironment("  ")).toBe("unknown");
	});

	it("refuses to guess at anything else", () => {
		expect(resolveEnvironment("staging")).toBe("unknown");
		expect(resolveEnvironment("prodution")).toBe("unknown");
		expect(resolveEnvironment("Development")).toBe("unknown");
	});
});

describe("buildHandshake", () => {
	it("reports an unclassifiable environment as the strictest one", () => {
		const handshake = buildHandshake({
			connectorVersion: "0.0.0",
			apiVersion: "2026-11-26",
			appName: "handshake-test",
			nodeEnv: "staging",
			readOnly: true,
			testClocks: false,
			billingTimeZone: "Africa/Nairobi",
		});
		expect(handshake.environment).toBe("production");
	});

	it("passes the three known environments through", () => {
		const of = (nodeEnv: string | undefined) =>
			buildHandshake({
				connectorVersion: "0.0.0",
				apiVersion: "2026-11-26",
				appName: "handshake-test",
				nodeEnv,
				readOnly: false,
				testClocks: false,
				billingTimeZone: "Africa/Nairobi",
			}).environment;
		expect(of("development")).toBe("development");
		expect(of("test")).toBe("test");
		expect(of("production")).toBe("production");
		expect(of(undefined)).toBe("production");
	});
});
