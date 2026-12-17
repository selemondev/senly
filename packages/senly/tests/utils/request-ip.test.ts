import { afterEach, describe, expect, it, vi } from "vitest";

import { cloudflare } from "@/core/plugins/tunnel";
import { getTrustedRequestIp } from "@/core/utils/request-ip";

const SPOOFED = new Headers({
	"cf-connecting-ip": "196.201.214.200",
	"x-senly-client-ip": "196.201.214.200",
});

describe("getTrustedRequestIp default trusted headers", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("trusts cf-connecting-ip in development while the tunnel plugin is registered", () => {
		vi.stubEnv("NODE_ENV", "development");

		expect(
			getTrustedRequestIp(
				new Headers({ "cf-connecting-ip": "196.201.214.200" }),
				{ plugins: [cloudflare()] },
			),
		).toBe("196.201.214.200");
	});

	it("never trusts x-senly-client-ip by default, even with the tunnel plugin", () => {
		vi.stubEnv("NODE_ENV", "development");

		expect(
			getTrustedRequestIp(
				new Headers({ "x-senly-client-ip": "196.201.214.200" }),
				{ plugins: [cloudflare()] },
			),
		).toBeNull();
	});

	it("trusts no header in development without the tunnel plugin", () => {
		vi.stubEnv("NODE_ENV", "development");

		expect(getTrustedRequestIp(SPOOFED)).toBeNull();
		expect(getTrustedRequestIp(SPOOFED, { plugins: [] })).toBeNull();
	});

	it.each(["production", "test", "staging"])(
		"trusts no header with NODE_ENV=%s, even with the tunnel plugin",
		(nodeEnv) => {
			vi.stubEnv("NODE_ENV", nodeEnv);

			expect(
				getTrustedRequestIp(SPOOFED, { plugins: [cloudflare()] }),
			).toBeNull();
		},
	);

	it("trusts exactly the configured headers when trustedIpHeaders is set", () => {
		vi.stubEnv("NODE_ENV", "development");

		expect(
			getTrustedRequestIp(SPOOFED, {
				trustedIpHeaders: ["x-senly-client-ip"],
				plugins: [cloudflare()],
			}),
		).toBe("196.201.214.200");
		expect(
			getTrustedRequestIp(SPOOFED, {
				trustedIpHeaders: [],
				plugins: [cloudflare()],
			}),
		).toBeNull();
	});
});
