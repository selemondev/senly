import { WebHookTrigger } from "@senly/shared";
import { expect, it } from "vitest";

import {
	generateSigningKeyPair,
	importSigningKey,
	signAsymmetric,
	verifyWithOptions,
	verifyWebhookFromRequest,
	webhookDeliveryHeaders,
} from "../src/index.js";

// Public example from the Standard Webhooks asymmetric signing specification.
it("matches the Standard Webhooks v2a example", async () => {
	const key = await importSigningKey(
		"whsk_4uKPjji/dhB8w6GW3YYDnIMYvXcdHrvH6lidTr4Z+EY=",
	);
	const body =
		'{"type":"contact.created","timestamp":"2022-11-03T20:26:10.344522Z","data":{"id":"1f81eb52-5198-4599-803e-771906343485"}}';
	const endpointId = "ep_2fVZdC8Kx9TR4ZoCqHWt3NnLgRb";
	const id = "msg_2KWPBgLlAfxdpx2AI54pPJ85f4W";
	const signature = await signAsymmetric(endpointId, id, 1674087231, body, key);
	expect(signature).toBe(
		"v2a,kG9XaxZjAEpKB8KeQQb5G1Xp73YH5Rf5gxoWe7cg1kYMiyspdtZXe9w+dAwKeOurAwxfqmlOG/QR4m9s37DzAg==",
	);
	await expect(
		verifyWithOptions(
			body,
			{
				"webhook-id": id,
				"webhook-signature": signature,
				"webhook-timestamp": "1674087231",
			},
			{
				endpointId,
				publicKeys: ["whpk_uWKK13PfwqyOgrqT0OrWKcS2uVD7e89+oUKnkoPjx7w="],
				tolerance: Number.MAX_SAFE_INTEGER,
			},
		),
	).resolves.toBeUndefined();
});

it("supports rotating trusted public keys without falling back to HMAC", async () => {
	const pair = await generateSigningKeyPair();
	const old = await generateSigningKeyPair();
	const ed25519 = await importSigningKey(pair.privateKey);
	const secret = "whsec_" + btoa("s".repeat(32));
	const endpointId = "we_one";
	const body = JSON.stringify({ type: "invoice.paid", data: { name: "💳" } });
	const headers = await webhookDeliveryHeaders({
		ed25519,
		secrets: [secret],
		endpointId,
		body,
		deliveryId: "whd_one",
		trigger: WebHookTrigger.RETRY,
		eventType: "invoice.paid",
		apiVersion: "2026-11-26",
		attempt: 2,
	});
	expect(headers).not.toHaveProperty("senly-endpoint-id");
	const request = new Request("https://example.com", {
		method: "POST",
		body,
		headers,
	});
	expect((await verifyWebhookFromRequest(request, { secret })).ok).toBe(true);
	expect(
		(
			await verifyWebhookFromRequest(request, {
				endpointId,
				publicKeys: [old.publicKey, pair.publicKey],
			})
		).ok,
	).toBe(true);
	for (const trust of [
		{ endpointId, publicKeys: [old.publicKey] },
		{ endpointId: "we_other", publicKeys: [pair.publicKey] },
	]) {
		await expect(verifyWithOptions(body, headers, trust)).rejects.toMatchObject(
			{
				code: "SIGNATURE_MISMATCH",
			},
		);
	}
	await expect(
		verifyWithOptions(
			body,
			{
				...headers,
				"webhook-signature": headers["webhook-signature"].split(" ")[0],
			},
			{ endpointId, publicKeys: [pair.publicKey] },
		),
	).rejects.toMatchObject({ code: "SIGNATURE_MISMATCH" });
});

it("rejects malformed publicKeys regardless of array order", async () => {
	const pair = await generateSigningKeyPair();
	const key = await importSigningKey(pair.privateKey);
	const endpointId = "we_order";
	const id = "msg_order";
	const timestamp = 1674087231;
	const body = '{"ok":true}';
	const signature = await signAsymmetric(endpointId, id, timestamp, body, key);
	const headers = {
		"webhook-id": id,
		"webhook-signature": signature,
		"webhook-timestamp": String(timestamp),
	};

	for (const publicKeys of [
		[pair.publicKey, "not-a-valid-key"],
		["not-a-valid-key", pair.publicKey],
	]) {
		await expect(
			verifyWithOptions(body, headers, {
				endpointId,
				publicKeys,
				tolerance: Number.MAX_SAFE_INTEGER,
			}),
		).rejects.toMatchObject({ code: "INVALID_SECRET" });
	}
});
