import { describe, expect, test } from "vitest";

import {
	getCallbackSourceIp,
	rememberSocketAddress,
} from "@/core/utils/request-ip";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";
const trusted = "196.201.214.200";
function post(url: string, body: string) {
	return new Request(url, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-real-ip": trusted,
			"x-forwarded-for": trusted,
			"x-senly-simulator": "1",
		},
		body,
	});
}
test("untrusted headers cannot override an explicitly trusted socket", () => {
	const req = post("https://merchant.example", "{}");
	const address = "203.0.113.7";
	rememberSocketAddress(req, req, { remoteAddress: address });
	expect(getCallbackSourceIp(req, { trustedIpHeaders: [] })).toBeNull();
	expect(
		getCallbackSourceIp(req, {
			trustedIpHeaders: [],
			trustSocketAddress: true,
		}),
	).toBe(address);
	expect(
		getCallbackSourceIp(req.clone(), {
			trustedIpHeaders: [],
			trustSocketAddress: true,
		}),
	).toBeNull();
});
describe.skipIf(refundUnavailable !== null)("simulator callback trust", () => {
	const pay = darajaRefundFixture();
	test("even a signed callback cannot spoof the provider in Studio", async () => {
		const { billing, callback, callbackBody } = await pay(1000);
		for (const remoteAddress of [undefined, "203.0.113.7", trusted]) {
			const result = await billing.handler(post(callback, callbackBody), {
				remoteAddress,
			});
			expect(result.status).toBe(remoteAddress === trusted ? 200 : 403);
		}
	});
});
