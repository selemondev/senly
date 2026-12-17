import { extractKey } from "@senly/webhooks";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { tunnelEventsToken } from "@/core/security";
import { signingSecrets } from "@/core/security/webhook-signing";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	BASE_URL,
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const HOUR_MS = 60 * 60_000;

type SecretResponse = {
	object: string;
	endpoint_id: string;
	secret: string;
	previous_secret_expires_at: number | null;
};

type CreateEndpointPayload = {
	url: string;
	enabled_events: string[];
	api_version: string;
	secret?: "generate";
};

type RequestBody = Record<
	string,
	string | number | boolean | readonly string[] | undefined
>;

describe.skipIf(skip !== null)(
	"webhook endpoint secret rotation (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let instanceSecret: string;
		let urlSeq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
			instanceSecret = app.context.secret;
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const call = async <T>(
			method: string,
			path: string,
			body?: RequestBody,
			idempotencyKey: string = crypto.randomUUID(),
		) => {
			const init: RequestInit = {
				method,
				headers: {
					"content-type": "application/json",
					"idempotency-key": idempotencyKey,
					authorization: `Bearer ${tunnelEventsToken(instanceSecret)}`,
				},
			};
			if (body !== undefined) {
				init.body = JSON.stringify(body);
			}
			const response = await app.senly.handler(
				new Request(`${BASE_URL}/api/billing${path}`, init),
			);
			const text = await response.text();
			// SAFETY: callers name the response shape of the route they call.
			return {
				status: response.status,
				json: (text ? JSON.parse(text) : null) as T,
			};
		};

		const createEndpoint = async (
			secret?: "generate",
		): Promise<{ id: string; secret: string }> => {
			urlSeq += 1;
			const payload: CreateEndpointPayload = {
				url: `https://example.com/rotation-${crypto.randomUUID()}-${urlSeq}`,
				enabled_events: ["invoice.paid"],
				api_version: "2026-11-26",
			};
			if (secret) {
				payload.secret = secret;
			}
			const created = await call<{ id: string; secret: string }>(
				"POST",
				"/webhook-endpoints",
				payload,
			);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			return created.json;
		};

		const signingAt = async (endpointId: string, at: Date) => {
			const state =
				await app.context.internalAdapter.findWebhookEndpointSigningState(
					endpointId,
				);
			return signingSecrets(state!, instanceSecret, at).secrets;
		};

		const updatedEvents = async (endpointId: string) =>
			(await app.events("webhook_endpoint.updated")).filter(
				(event) => event.object_id === endpointId.replace(/^we_/, ""),
			);

		test("an endpoint created without a secret field gets its own generated secret and never the instance secret", async () => {
			const created = await createEndpoint();

			expect(created.secret).toMatch(/^whsec_/);
			const signing = await signingAt(created.id, new Date());
			expect(signing).toEqual([created.secret]);
			expect(signing).not.toContain(instanceSecret);

			const fetched = await call<{ id: string; shared_secret?: boolean }>(
				"GET",
				`/webhook-endpoints/${created.id}`,
			);
			expect(fetched.json).not.toHaveProperty("shared_secret");

			const secret = await call<SecretResponse>(
				"GET",
				`/webhook-endpoints/${created.id}/secret`,
			);
			expect(secret.status).toBe(200);
			expect(secret.json).toEqual({
				object: "webhook_endpoint_secret",
				endpoint_id: created.id,
				secret: created.secret,
				previous_secret_expires_at: null,
			});
		});

		test("rotating from one own secret to another keeps the older one for the window, then only the new one", async () => {
			const endpoint = await createEndpoint("generate");
			const first = endpoint.secret;
			const before = Date.now();

			const rotated = await call<SecretResponse>(
				"POST",
				`/webhook-endpoints/${endpoint.id}/rotate_secret`,
				{ expires_in_hours: 6 },
			);

			expect(rotated.status).toBe(200);
			expect(rotated.json.secret).toMatch(/^whsec_/);
			expect(rotated.json.secret).not.toBe(first);
			expect(rotated.json.previous_secret_expires_at! * 1000).toBeGreaterThan(
				before + 6 * HOUR_MS - 5_000,
			);
			expect(await signingAt(endpoint.id, new Date())).toEqual([
				rotated.json.secret,
				first,
			]);
			expect(
				await signingAt(endpoint.id, new Date(Date.now() + 7 * HOUR_MS)),
			).toEqual([rotated.json.secret]);
		});

		test("a second rotation inside the window drops the oldest secret", async () => {
			const endpoint = await createEndpoint("generate");
			const first = endpoint.secret;
			const second = await call<SecretResponse>(
				"POST",
				`/webhook-endpoints/${endpoint.id}/rotate_secret`,
				{},
			);

			const third = await call<SecretResponse>(
				"POST",
				`/webhook-endpoints/${endpoint.id}/rotate_secret`,
				{},
			);

			const signing = await signingAt(endpoint.id, new Date());
			expect(signing).toEqual([third.json.secret, second.json.secret]);
			expect(signing).not.toContain(first);
		});

		test("expires_in_hours 0 drops the previous secret at once", async () => {
			const endpoint = await createEndpoint("generate");

			const rotated = await call<SecretResponse>(
				"POST",
				`/webhook-endpoints/${endpoint.id}/rotate_secret`,
				{ expires_in_hours: 0 },
			);

			expect(rotated.status).toBe(200);
			expect(rotated.json.previous_secret_expires_at).toBeNull();
			expect(await signingAt(endpoint.id, new Date())).toEqual([
				rotated.json.secret,
			]);
		});

		test("a replay with the same Idempotency-Key returns the same secret without rotating again", async () => {
			const endpoint = await createEndpoint();
			const key = crypto.randomUUID();
			const path = `/webhook-endpoints/${endpoint.id}/rotate_secret`;

			const first = await call<SecretResponse>("POST", path, {}, key);
			const replay = await call<SecretResponse>("POST", path, {}, key);

			expect(first.status).toBe(200);
			expect(replay.status).toBe(200);
			expect(replay.json.secret).toBe(first.json.secret);
			expect(await updatedEvents(endpoint.id)).toHaveLength(1);
			expect(await signingAt(endpoint.id, new Date())).toEqual([
				first.json.secret,
				endpoint.secret,
			]);
		});

		test("the same Idempotency-Key with a different body is refused", async () => {
			const endpoint = await createEndpoint();
			const key = crypto.randomUUID();
			const path = `/webhook-endpoints/${endpoint.id}/rotate_secret`;
			await call("POST", path, { expires_in_hours: 1 }, key);

			const reused = await call<{ error: { code: string } }>(
				"POST",
				path,
				{ expires_in_hours: 2 },
				key,
			);

			expect([reused.status, reused.json.error.code]).toEqual([
				422,
				"IDEMPOTENCY_KEY_REUSE",
			]);
		});

		test.each([
			[
				"an invalid imported secret",
				{ secret: "not-a-secret" },
				"INVALID_WEBHOOK_SECRET",
			],
			[
				"the removed shared option, so no endpoint moves to the instance secret",
				{ shared: true },
				"VALIDATION_ERROR",
			],
			["more than 168 hours", { expires_in_hours: 169 }, "VALIDATION_ERROR"],
		])("refuses %s with 400", async (_label, body, code) => {
			const endpoint = await createEndpoint();

			const rotated = await call<{ error: { code: string } }>(
				"POST",
				`/webhook-endpoints/${endpoint.id}/rotate_secret`,
				body,
			);

			expect([rotated.status, rotated.json.error.code]).toEqual([400, code]);
			expect(await updatedEvents(endpoint.id)).toHaveLength(0);
			expect(await signingAt(endpoint.id, new Date())).toEqual([
				endpoint.secret,
			]);
		});

		test("refuses to create or rotate to a whsec_ secret with the instance secret's key", async () => {
			const rootAsWhsec = `whsec_${Buffer.from(extractKey(instanceSecret)).toString("base64")}`;
			urlSeq += 1;
			const created = await call<{ error: { code: string } }>(
				"POST",
				"/webhook-endpoints",
				{
					url: `https://example.com/root-import-${crypto.randomUUID()}-${urlSeq}`,
					enabled_events: ["invoice.paid"],
					api_version: "2026-11-26",
					secret: rootAsWhsec,
				},
			);
			expect([created.status, created.json.error.code]).toEqual([
				400,
				"INVALID_WEBHOOK_SECRET",
			]);

			const endpoint = await createEndpoint();
			const rotated = await call<{ error: { code: string } }>(
				"POST",
				`/webhook-endpoints/${endpoint.id}/rotate_secret`,
				{ secret: rootAsWhsec },
			);
			expect([rotated.status, rotated.json.error.code]).toEqual([
				400,
				"INVALID_WEBHOOK_SECRET",
			]);
			expect(await signingAt(endpoint.id, new Date())).toEqual([
				endpoint.secret,
			]);
			expect(await updatedEvents(endpoint.id)).toHaveLength(0);
		});

		const importEndpoint = (secret: string) =>
			call<{ id: string; error: { code: string } }>(
				"POST",
				"/webhook-endpoints",
				{
					url: "https://example.com/" + crypto.randomUUID(),
					enabled_events: ["invoice.paid"],
					api_version: "2026-11-26",
					secret,
				},
			);

		test("serializes simultaneous imports and rejects the same effective HMAC key", async () => {
			const key = Buffer.from(crypto.randomUUID());
			const sameKey = Buffer.concat([key, Buffer.alloc(1)]);
			const results = await Promise.all(
				[key, sameKey].map((bytes) =>
					importEndpoint("whsec_" + bytes.toString("base64")),
				),
			);
			expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
			expect(results.find((r) => r.status === 409)?.json.error.code).toBe(
				"DUPLICATE_WEBHOOK_SECRET",
			);
		});

		test("reserves a signing key across rotation until its overlap ends", async () => {
			const a = await createEndpoint();
			const b = await createEndpoint();
			const rotate = (endpointId: string, secret?: string) =>
				call<{ error: { code: string } }>(
					"POST",
					"/webhook-endpoints/" + endpointId + "/rotate_secret",
					{ secret, expires_in_hours: 1 },
				);
			expect((await rotate(b.id, a.secret)).status).toBe(409);
			expect((await rotate(a.id)).status).toBe(200);
			expect((await importEndpoint(a.secret)).status).toBe(409);
			expect((await rotate(b.id, a.secret)).status).toBe(409);
			expect((await rotate(a.id)).status).toBe(200);
			expect((await rotate(b.id, a.secret)).status).toBe(200);
		});

		test("an unknown endpoint answers 404", async () => {
			const rotated = await call<{ error: { code: string } }>(
				"POST",
				`/webhook-endpoints/we_${crypto.randomUUID()}/rotate_secret`,
				{},
			);

			expect([rotated.status, rotated.json.error.code]).toEqual([
				404,
				"WEBHOOK_ENDPOINT_NOT_FOUND",
			]);
		});
	},
);
