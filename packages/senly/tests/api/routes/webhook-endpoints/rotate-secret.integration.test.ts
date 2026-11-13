import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { webhookEndpointCreateRequestSchema } from "@/core/schemas";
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
	shared: boolean;
	secret: string | null;
	previous_secret_expires_at: number | null;
};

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
			body?: unknown,
			idempotencyKey: string = crypto.randomUUID(),
		) => {
			const response = await app.senly.handler(
				new Request(`${BASE_URL}/api/billing${path}`, {
					method,
					headers: {
						"content-type": "application/json",
						"idempotency-key": idempotencyKey,
						authorization: `Bearer ${tunnelEventsToken(instanceSecret)}`,
					},
					...(body !== undefined && { body: JSON.stringify(body) }),
				}),
			);
			const text = await response.text();
			// SAFETY: callers name the response shape of the route they call.
			return {
				status: response.status,
				json: (text ? JSON.parse(text) : null) as T,
			};
		};

		const createEndpoint = async (
			secret?: "generate" | "shared",
		): Promise<{ id: string; secret?: string }> => {
			urlSeq += 1;
			const url = `https://example.com/rotation-${crypto.randomUUID()}-${urlSeq}`;
			if (secret === "shared") {
				const { id } = await app.context.internalAdapter.createWebhookEndpoint(
					webhookEndpointCreateRequestSchema.parse({
						url,
						enabled_events: ["invoice.paid"],
						api_version: "2026-08-27",
					}),
				);
				return { id };
			}
			const created = await call<{ id: string; secret?: string }>(
				"POST",
				"/webhook-endpoints",
				{
					url,
					enabled_events: ["invoice.paid"],
					api_version: "2026-08-27",
					...(secret ? { secret } : {}),
				},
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

		test("an endpoint created without a secret field gets its own generated secret", async () => {
			const created = await createEndpoint();

			expect(created.secret).toMatch(/^whsec_/);
			const signing = await signingAt(created.id, new Date());
			expect(signing).toEqual([created.secret]);
			expect(signing).not.toContain(instanceSecret);

			const fetched = await call<{ shared_secret: boolean }>(
				"GET",
				`/webhook-endpoints/${created.id}`,
			);
			expect(fetched.json.shared_secret).toBe(false);
		});

		test("moving a shared endpoint to its own secret signs with both secrets for the window, then only the new one", async () => {
			const endpoint = await createEndpoint("shared");
			const before = Date.now();

			const rotated = await call<SecretResponse>(
				"POST",
				`/webhook-endpoints/${endpoint.id}/rotate_secret`,
				{ expires_in_hours: 6 },
			);

			expect(rotated.status).toBe(200);
			expect(rotated.json).toMatchObject({
				object: "webhook_endpoint_secret",
				endpoint_id: endpoint.id,
				shared: false,
			});
			expect(rotated.json.secret).toMatch(/^whsec_/);
			expect(rotated.json.previous_secret_expires_at! * 1000).toBeGreaterThan(
				before + 6 * HOUR_MS - 5_000,
			);
			expect(rotated.json.previous_secret_expires_at! * 1000).toBeLessThan(
				Date.now() + 6 * HOUR_MS + 5_000,
			);
			expect(await signingAt(endpoint.id, new Date())).toEqual([
				rotated.json.secret,
				instanceSecret,
			]);
			expect(
				await signingAt(endpoint.id, new Date(Date.now() + 7 * HOUR_MS)),
			).toEqual([rotated.json.secret]);
			expect(
				(
					await call<SecretResponse>(
						"GET",
						`/webhook-endpoints/${endpoint.id}/secret`,
					)
				).json.secret,
			).toBe(rotated.json.secret);
		});

		test("moving an endpoint with its own secret back to the shared secret keeps the old own secret for the window", async () => {
			const endpoint = await createEndpoint("generate");
			const own = endpoint.secret!;

			const rotated = await call<SecretResponse>(
				"POST",
				`/webhook-endpoints/${endpoint.id}/rotate_secret`,
				{ shared: true },
			);

			expect(rotated.status).toBe(200);
			expect(rotated.json).toMatchObject({ shared: true, secret: null });
			expect(rotated.json.previous_secret_expires_at).not.toBeNull();
			expect(await signingAt(endpoint.id, new Date())).toEqual([
				instanceSecret,
				own,
			]);
			expect(
				await signingAt(endpoint.id, new Date(Date.now() + 25 * HOUR_MS)),
			).toEqual([instanceSecret]);
			const retrieved = await call<{ error: { code: string } }>(
				"GET",
				`/webhook-endpoints/${endpoint.id}/secret`,
			);
			expect([retrieved.status, retrieved.json.error.code]).toEqual([
				409,
				"WEBHOOK_ENDPOINT_SECRET_SHARED",
			]);
		});

		test("rotating from one own secret to another keeps the older one for the window", async () => {
			const endpoint = await createEndpoint("generate");
			const first = endpoint.secret!;

			const rotated = await call<SecretResponse>(
				"POST",
				`/webhook-endpoints/${endpoint.id}/rotate_secret`,
				{},
			);

			expect(rotated.json.secret).not.toBe(first);
			expect(await signingAt(endpoint.id, new Date())).toEqual([
				rotated.json.secret,
				first,
			]);
		});

		test("a second rotation inside the window drops the oldest secret", async () => {
			const endpoint = await createEndpoint("generate");
			const first = endpoint.secret!;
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

		test.each([
			["from the shared secret", "shared" as const],
			["from an own secret", "generate" as const],
		])(
			"expires_in_hours 0 %s drops the previous secret at once",
			async (_label, initial) => {
				const endpoint = await createEndpoint(initial);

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
			},
		);

		test("shared: true on an endpoint that already signs with the shared secret changes nothing and emits no event", async () => {
			const endpoint = await createEndpoint("shared");

			const rotated = await call<SecretResponse>(
				"POST",
				`/webhook-endpoints/${endpoint.id}/rotate_secret`,
				{ shared: true },
			);

			expect(rotated.status).toBe(200);
			expect(rotated.json).toMatchObject({
				shared: true,
				secret: null,
				previous_secret_expires_at: null,
			});
			expect(await signingAt(endpoint.id, new Date())).toEqual([
				instanceSecret,
			]);
			expect(await updatedEvents(endpoint.id)).toHaveLength(0);
		});

		test("a replay with the same Idempotency-Key returns the same secret without rotating again", async () => {
			const endpoint = await createEndpoint("shared");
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
				instanceSecret,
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
				"both secret and shared",
				{ secret: "whsec_c2VjcmV0c2VjcmV0c2VjcmV0c2VjcmV0", shared: true },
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
