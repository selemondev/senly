import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HostnameResolver } from "../src/validate-destination.js";
import { validateWebhookDestinationUrl } from "../src/validate-destination.js";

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
		["https://api.local", "hostname is blocked"],
		["https://api.local.", "hostname is blocked"],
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
