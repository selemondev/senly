import { afterEach, describe, expect, it, vi } from "vitest";

import { getTrustedRequestIp } from "@/core/utils/request-ip";

describe("getTrustedRequestIp default trusted headers", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("prefers cf-connecting-ip over x-senly-client-ip in development", () => {
		vi.stubEnv("NODE_ENV", "development");
		const headers = new Headers({
			"cf-connecting-ip": "196.201.214.200",
			"x-senly-client-ip": "203.0.113.7",
		});

		expect(getTrustedRequestIp(headers)).toBe("196.201.214.200");
	});

	it("falls back to x-senly-client-ip in development without cf-connecting-ip", () => {
		vi.stubEnv("NODE_ENV", "development");
		const headers = new Headers({ "x-senly-client-ip": "203.0.113.7" });

		expect(getTrustedRequestIp(headers)).toBe("203.0.113.7");
	});

	it("trusts no header in production without configuration", () => {
		vi.stubEnv("NODE_ENV", "production");
		const headers = new Headers({
			"cf-connecting-ip": "196.201.214.200",
			"x-senly-client-ip": "203.0.113.7",
		});

		expect(getTrustedRequestIp(headers)).toBeNull();
	});
});
