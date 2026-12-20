import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HostnameResolver } from "../src/validate-destination.js";
import {
	findWebhookUrlProblem,
	validateWebhookDestinationUrl,
} from "../src/validate-destination.js";

const resolveHostname = vi.fn<HostnameResolver>();

beforeEach(() => {
	resolveHostname.mockReset();
});

describe("validateWebhookDestinationUrl URL policy", () => {
	it.each([
		["not-a-url", "Invalid webhook destination URL"],
		["http://example.com", "must use HTTPS"],
		["https://user:pass@example.com", "must not contain embedded credentials"],
		["https://localhost", "hostname is blocked"],
		["https://localhost.", "hostname is blocked"],
		["https://localhost..", "hostname is blocked"],
		["https://sub.localhost..", "hostname is blocked"],
		["https:localhost..", "hostname is blocked"],
		["https://api.local", "hostname is blocked"],
		["https://api.local.", "hostname is blocked"],
		["https://api.local..", "hostname is blocked"],
		["https://example..com", "Invalid webhook destination URL"],
		["https://example.com..", "Invalid webhook destination URL"],
	])("rejects %s", async (url, message) => {
		await expect(validateWebhookDestinationUrl(url)).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			message: expect.stringContaining(message),
			retryable: false,
		});
	});

	it.each([
		"https://0.0.0.0",
		"https://10.0.0.1",
		"https://127.0.0.1",
		"https://169.254.1.1",
		"https://172.16.0.1",
		"https://192.168.1.1",
	])("rejects private IPv4 literal %s", async (url) => {
		await expect(validateWebhookDestinationUrl(url)).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			message: expect.stringContaining("blocked"),
			retryable: false,
		});
		expect(resolveHostname).not.toHaveBeenCalled();
	});

	it.each([
		"https://[::]",
		"https://[::1]",
		"https://[fc00::1]",
		"https://[fd00::1]",
		"https://[fe80::1]",
		"https://[fe90::1]",
		"https://[::ffff:127.0.0.1]",
	])("rejects private IPv6 literal %s", async (url) => {
		await expect(validateWebhookDestinationUrl(url)).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			retryable: false,
		});
		expect(resolveHostname).not.toHaveBeenCalled();
	});

	it.each(["https://8.8.8.8", "https://[2606:4700:4700::1111]"])(
		"accepts public IP literal %s without hostname resolution",
		async (url) => {
			await expect(validateWebhookDestinationUrl(url)).resolves.toBeUndefined();
			expect(resolveHostname).not.toHaveBeenCalled();
		},
	);

	it.each([
		"https://0.1.2.3",
		"https://100.64.0.1",
		"https://100.127.255.255",
		"https://127.8.9.10",
		"https://172.31.255.255",
		"https://192.0.0.8",
		"https://192.0.2.1",
		"https://192.88.99.1",
		"https://198.18.0.1",
		"https://198.19.255.255",
		"https://198.51.100.7",
		"https://203.0.113.9",
		"https://224.0.0.1",
		"https://239.255.255.250",
		"https://240.0.0.1",
		"https://168.63.129.16",
		"https://255.255.255.255",
	])("rejects special-purpose IPv4 literal %s", async (url) => {
		await expect(validateWebhookDestinationUrl(url)).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			message: expect.stringContaining("blocked private IPv4 address"),
			retryable: false,
		});
	});

	it.each([
		"https://[::7f00:1]",
		"https://[::ffff:169.254.169.254]",
		"https://[::ffff:0:a00:1]",
		"https://[64:ff9b::a9fe:a9fe]",
		"https://[64:ff9b:1::1]",
		"https://[100::1]",
		"https://[2001::1]",
		"https://[2001:1ff::1]",
		"https://[2001:db8::1]",
		"https://[2002:a9fe:a9fe::1]",
		"https://[3fff::1]",
		"https://[fec0::1]",
		"https://[ff02::1]",
	])("rejects special-purpose IPv6 literal %s", async (url) => {
		await expect(validateWebhookDestinationUrl(url)).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			message: expect.stringContaining("blocked private IPv6 address"),
			retryable: false,
		});
	});

	it.each([
		"https://100.63.255.255",
		"https://100.128.0.1",
		"https://198.17.255.255",
		"https://198.20.0.1",
		"https://168.63.129.15",
		"https://168.63.129.17",
		"https://223.255.255.254",
		"https://[2001:200::1]",
		"https://[64:ff9c::1]",
	])("accepts public address %s next to a blocked range", async (url) => {
		await expect(validateWebhookDestinationUrl(url)).resolves.toBeUndefined();
	});

	it.each([
		["https://[64:ff9b::a9fe:a9fe]", "169.254.169.254"],
		["https://[::ffff:127.0.0.1]", "127.0.0.1"],
		["https://[::ffff:0:a00:1]", "10.0.0.1"],
	])("rejects %s, which embeds blocked IPv4 %s", async (url) => {
		await expect(validateWebhookDestinationUrl(url)).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			message: expect.stringContaining("blocked private IPv6 address"),
			retryable: false,
		});
	});

	it.each([
		["https://[64:ff9b::808:808]", "8.8.8.8"],
		["https://[::ffff:8.8.8.8]", "8.8.8.8"],
		["https://[::ffff:0:808:808]", "8.8.8.8"],
	])("accepts %s, which embeds public IPv4 %s", async (url) => {
		await expect(validateWebhookDestinationUrl(url)).resolves.toBeUndefined();
	});

	it("requires a resolver for non-literal hostnames", async () => {
		await expect(
			validateWebhookDestinationUrl("https://example.com/hooks"),
		).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			message: expect.stringContaining("hostname resolver is required"),
			retryable: false,
		});
	});
});

describe("validateWebhookDestinationUrl hostname policy", () => {
	it("accepts a hostname only when every resolved address is public", async () => {
		resolveHostname.mockResolvedValue([
			"93.184.216.34",
			"2606:2800:220:1:248:1893:25c8:1946",
		]);

		await expect(
			validateWebhookDestinationUrl("https://Example.COM./hooks", {
				resolveHostname,
			}),
		).resolves.toBeUndefined();
		expect(resolveHostname).toHaveBeenCalledWith("example.com");
	});

	it("rejects a hostname when any resolved address is private", async () => {
		resolveHostname.mockResolvedValue(["93.184.216.34", "10.0.0.8"]);

		await expect(
			validateWebhookDestinationUrl("https://example.com/hooks", {
				resolveHostname,
			}),
		).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			message: expect.stringContaining("blocked private IPv4 address"),
			retryable: false,
		});
	});

	it("rejects invalid resolver output", async () => {
		resolveHostname.mockResolvedValue(["not-an-ip-address"]);

		await expect(
			validateWebhookDestinationUrl("https://example.com/hooks", {
				resolveHostname,
			}),
		).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			message: expect.stringContaining("invalid IP address"),
			retryable: false,
		});
	});

	it("marks resolver failures as retryable", async () => {
		resolveHostname.mockRejectedValue(new Error("resolver unavailable"));

		await expect(
			validateWebhookDestinationUrl("https://example.com/hooks", {
				resolveHostname,
			}),
		).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			message: expect.stringContaining("Failed to resolve"),
			retryable: true,
		});
	});

	it("marks an empty resolver response as retryable", async () => {
		resolveHostname.mockResolvedValue([]);

		await expect(
			validateWebhookDestinationUrl("https://example.com/hooks", {
				resolveHostname,
			}),
		).rejects.toMatchObject({
			name: "WebhookDeliveryError",
			message: expect.stringContaining("resolved to no addresses"),
			retryable: true,
		});
	});
});

describe("findWebhookUrlProblem", () => {
	it.each([
		["not-a-url", "URL is not a valid URL."],
		["http://example.com", "URL must use HTTPS."],
		[
			"https://user:pass@example.com",
			"URL must not include a username or password.",
		],
		[
			"https://localhost/x",
			"URL host localhost is a local address. Use a public HTTPS host.",
		],
		[
			"https://localhost../x",
			"URL host localhost is a local address. Use a public HTTPS host.",
		],
		[
			"https://sub.localhost../x",
			"URL host sub.localhost is a local address. Use a public HTTPS host.",
		],
		[
			"https:localhost..",
			"URL host localhost is a local address. Use a public HTTPS host.",
		],
		["https://example.com../x", "URL is not a valid URL."],
		[
			"https://hooks.local./x",
			"URL host hooks.local is a local address. Use a public HTTPS host.",
		],
		[
			"https://app.localhost/x",
			"URL host app.localhost is a local address. Use a public HTTPS host.",
		],
		[
			"https://127.0.0.1/x",
			"URL host 127.0.0.1 is a private or reserved IP address. Use a public HTTPS host.",
		],
		[
			"https://10.0.0.5/x",
			"URL host 10.0.0.5 is a private or reserved IP address. Use a public HTTPS host.",
		],
		[
			"https://[::ffff:127.0.0.1]/x",
			"URL host ::ffff:7f00:1 is a private or reserved IP address. Use a public HTTPS host.",
		],
	])("names the rule %s breaks", (url, message) => {
		expect(findWebhookUrlProblem(url)).toBe(message);
	});

	it.each([
		"https://hooks.example.com/senly",
		"https://8.8.8.8/hooks",
		"https://[2606:4700:4700::1111]/hooks",
	])("accepts the public destination %s without resolving it", (url) => {
		expect(findWebhookUrlProblem(url)).toBeUndefined();
	});
});
