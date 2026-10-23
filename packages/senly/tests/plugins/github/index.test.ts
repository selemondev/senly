import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { signBenefitPortalToken } from "@/core/benefits/benefit-portal-token";
import { signOAuthState } from "@/core/benefits/oauth-state";
import type { SenlyPluginContext } from "@/core/plugins";
import { github } from "@/core/plugins/github";
import type { GithubClient } from "@/core/plugins/github/types";
import { isSealed, openSecret, sealSecret } from "@/core/security/secret-box";
import { createStagedTransaction } from "@/test-support/staged-transaction";

const SECRET = "instance-secret-with-plenty-of-entropy-0123456789";
const CUSTOMER_ID = "cus_01923f3a7c2e70008000000000000001";
const BENEFIT_ID = "ben_github_0001";
const GRANT_ID = "bgr_github_0001";
const FULFILLMENT_ID = "bfl_github_0001";
const GITHUB_USER_ID = 4242;
const GITHUB_LOGIN = "ada";

const passthrough = createPaymentMiddleware(async () => ({}));

type ClientCalls = {
	exchangeCode: unknown[];
	getCurrentUser: unknown[];
	addCollaborator: unknown[];
	removeCollaborator: unknown[];
};

const makeFakeClient = (
	overrides: Partial<GithubClient> = {},
): { client: GithubClient; calls: ClientCalls } => {
	const calls: ClientCalls = {
		exchangeCode: [],
		getCurrentUser: [],
		addCollaborator: [],
		removeCollaborator: [],
	};
	const client: GithubClient = {
		exchangeCode: async (input) => {
			calls.exchangeCode.push(input);
			return {
				access_token: "gho_user-access-token",
				scope: "read:user",
				token_type: "bearer",
			};
		},
		getCurrentUser: async (token) => {
			calls.getCurrentUser.push(token);
			return { id: GITHUB_USER_ID, login: GITHUB_LOGIN };
		},
		addCollaborator: async (input) => {
			calls.addCollaborator.push(input);
			return { invited: true };
		},
		removeCollaborator: async (input) => {
			calls.removeCollaborator.push(input);
		},
		...overrides,
	};
	return { client, calls };
};

type EnqueuedJob = { name: string; payload: unknown; options?: unknown };
type AdapterUpdate = {
	id: string;
	currentStatuses: string[];
	patch: Record<string, unknown>;
};

type CtxParts = {
	ctx: SenlyPluginContext;
	enqueued: EnqueuedJob[];
	updates: AdapterUpdate[];
	upserts: Record<string, unknown>[];
	created: unknown[];
	events: Record<string, unknown>[];
	commits: string[][];
};

const buildCtx = (
	adapterOverrides: Record<string, unknown> = {},
	{ failEventType }: { failEventType?: string } = {},
): CtxParts => {
	const enqueued: EnqueuedJob[] = [];
	const updates: AdapterUpdate[] = [];
	const upserts: Record<string, unknown>[] = [];
	const created: unknown[] = [];
	// emitBenefitFulfillmentEvent writes its durable event rows through internalAdapter.createEvent.
	const events: Record<string, unknown>[] = [];
	const tx = createStagedTransaction();
	let stateVersion = 0;

	const internalAdapter = {
		updateBenefitFulfillmentStatusIfCurrent: async (
			id: string,
			currentStatuses: string[],
			patch: Record<string, unknown>,
		) => {
			tx.write(`status:${patch.status}`, () =>
				updates.push({ id, currentStatuses, patch }),
			);
			return { id, ...patch };
		},
		upsertBenefitOauthLink: async (input: Record<string, unknown>) => {
			tx.write("upsert:link", () => upserts.push(input));
			return { id: "bol_0001", ...input };
		},
		createBenefitFulfillment: async (input: unknown) => {
			created.push(input);
			return { id: FULFILLMENT_ID, ...(input as object) };
		},
		createEvent: async (input: Record<string, unknown>) => {
			if (input.type === failEventType) {
				throw new Error(`forced ${input.type} failure`);
			}
			tx.write(`event:${input.type}`, () => events.push(input));
			return { id: "evt_github_0001", ...input };
		},
		bumpCustomerStateVersion: async (customerId: string) => {
			tx.write(`bump:${customerId}`, () => {});
			stateVersion += 1;
			return stateVersion;
		},
		findBenefitGrantById: async (id: string) => ({
			id,
			benefit_id: BENEFIT_ID,
			customer_id: CUSTOMER_ID,
			status: "GRANTED",
		}),
		...adapterOverrides,
	} as unknown as SenlyPluginContext["internalAdapter"];

	const ctx = {
		pluginId: "github",
		namespace: "github",
		appName: "Test",
		baseURL: "https://host/api/billing",
		version: "2026-08-27",
		options: { secret: SECRET, version: "2026-08-27" },
		adapter: tx.adapter,
		internalAdapter,
		// emitBenefitFulfillmentEvent publishes after the durable write, so a no-op emit is enough.
		runtimeEvents: { emit: (event: unknown) => event },
		logger: {
			set() {},
			debug() {},
			info() {},
			warn() {},
			error() {},
		},
		rateLimit: () => passthrough,
		jobs: {
			enqueue: async (name: string, payload: unknown, options?: unknown) => {
				enqueued.push({ name, payload, options });
			},
		},
	} as unknown as SenlyPluginContext;

	return {
		ctx,
		enqueued,
		updates,
		upserts,
		created,
		events,
		commits: tx.commits,
	};
};

const githubBenefit = (props: Record<string, unknown>) => ({
	id: BENEFIT_ID,
	type: "GITHUB_REPOSITORY",
	slug: "github",
	name: "Private repo",
	properties: props,
});

describe("github oauthCallback", () => {
	it("seals the access token, upserts the link (never plaintext, refresh null), and re-enqueues delivery", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx, enqueued, upserts } = buildCtx({
			findBenefitFulfillmentsByCustomer: async () => [
				{
					id: FULFILLMENT_ID,
					benefit_grant_id: GRANT_ID,
					provider: "GITHUB_REPOSITORY",
					status: "PENDING",
				},
			],
			findBenefitGrantById: async (id: string) =>
				id === GRANT_ID
					? {
							id: GRANT_ID,
							benefit_id: BENEFIT_ID,
							customer_id: CUSTOMER_ID,
							status: "GRANTED",
						}
					: null,
		});

		const plugin = github({
			clientId: "client-123",
			clientSecret: "secret-abc",
			token: "merchant-token",
			client,
		});

		const portalToken = signBenefitPortalToken(CUSTOMER_ID, SECRET);
		const state = signOAuthState(
			{
				portalToken,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);

		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing GitHub endpoints");
		const endpoint = endpointTree.oauthCallback;
		const res = (await endpoint({
			query: { code: "auth-code", state },
			context: { options: { version: "2026-08-27" } },
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe(
			`https://host/benefits/${portalToken}?connected=github`,
		);

		expect(calls.exchangeCode).toHaveLength(1);
		expect(calls.getCurrentUser).toEqual(["gho_user-access-token"]);

		expect(upserts).toHaveLength(1);
		const link = upserts[0] as Record<string, unknown>;
		expect(link.external_id).toBe(String(GITHUB_USER_ID));
		expect(link.external_username).toBe(GITHUB_LOGIN);
		expect(link.refresh_token).toBeNull();
		expect(isSealed(link.access_token as string)).toBe(true);
		expect(link.access_token).not.toBe("gho_user-access-token");
		expect(openSecret(link.access_token as string, SECRET)).toBe(
			"gho_user-access-token",
		);

		const deliver = enqueued.find((j) => j.name === "deliver");
		expect(deliver?.payload).toMatchObject({
			benefitGrantId: GRANT_ID,
			benefitId: BENEFIT_ID,
			customerId: CUSTOMER_ID,
		});
	});

	it("does not re-enqueue delivery for a fulfillment whose grant was revoked", async () => {
		const { client } = makeFakeClient();
		const { ctx, enqueued, upserts } = buildCtx({
			findBenefitFulfillmentsByCustomer: async () => [
				{
					id: FULFILLMENT_ID,
					benefit_grant_id: GRANT_ID,
					provider: "GITHUB_REPOSITORY",
					status: "PENDING",
				},
			],
			findBenefitGrantById: async (id: string) => ({
				id,
				benefit_id: BENEFIT_ID,
				customer_id: CUSTOMER_ID,
				status: "REVOKED",
			}),
		});

		const plugin = github({
			clientId: "client-123",
			clientSecret: "secret-abc",
			token: "merchant-token",
			client,
		});
		const portalToken = signBenefitPortalToken(CUSTOMER_ID, SECRET);
		const state = signOAuthState(
			{
				portalToken,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing GitHub endpoints");
		const res = (await endpointTree.oauthCallback({
			query: { code: "auth-code", state },
			context: { options: { version: "2026-08-27" } },
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(302);
		expect(upserts).toHaveLength(1);
		expect(enqueued.filter((j) => j.name === "deliver")).toHaveLength(0);
	});

	it("commits the link and one customer.state_changed in one transaction", async () => {
		const { client } = makeFakeClient();
		const { ctx, commits, events } = buildCtx({
			findBenefitFulfillmentsByCustomer: async () => [],
		});
		const plugin = github({
			clientId: "client-123",
			clientSecret: "secret-abc",
			token: "merchant-token",
			client,
		});
		const portalToken = signBenefitPortalToken(CUSTOMER_ID, SECRET);
		const state = signOAuthState(
			{
				portalToken,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing GitHub endpoints");
		const res = (await endpointTree.oauthCallback({
			query: { code: "auth-code", state },
			context: { options: { version: "2026-08-27" } },
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(302);
		expect(commits).toEqual([
			[`bump:${CUSTOMER_ID}`, "event:customer.state_changed", "upsert:link"],
		]);
		expect(events).toEqual([
			expect.objectContaining({
				type: "customer.state_changed",
				data: { customer_id: CUSTOMER_ID, version: 1 },
			}),
		]);
	});

	it("rejects a tampered/forged state with 400 and never upserts", async () => {
		const { client } = makeFakeClient();
		const { ctx, upserts } = buildCtx();
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "t",
			client,
		});

		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing GitHub endpoints");
		const endpoint = endpointTree.oauthCallback;
		const res = (await endpoint({
			query: { code: "auth-code", state: "not-a-valid-signed-state" },
			context: { options: { version: "2026-08-27" } },
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(400);
		expect(upserts).toHaveLength(0);
	});

	it("rejects an expired state with 400 and never upserts", async () => {
		const { client } = makeFakeClient();
		const { ctx, upserts } = buildCtx();
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "t",
			client,
		});

		const portalToken = signBenefitPortalToken(CUSTOMER_ID, SECRET);
		const staleState = signOAuthState(
			{
				portalToken,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: Math.floor(Date.now() / 1000) - 10_000,
				ttlSeconds: 1,
			},
			SECRET,
		);

		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing GitHub endpoints");
		const endpoint = endpointTree.oauthCallback;
		const res = (await endpoint({
			query: { code: "auth-code", state: staleState },
			context: { options: { version: "2026-08-27" } },
			asResponse: true,
		})) as Response;

		expect(res.status).toBe(400);
		expect(upserts).toHaveLength(0);
	});
});

describe("github deliver job", () => {
	it("removes terminal jobs so a re-grant's stable jobId is not deduped away", () => {
		const plugin = github({ clientId: "c", clientSecret: "s", token: "t" });
		const deliver = plugin.jobs?.().deliver;
		expect(deliver?.options?.removeOnComplete).toBe(true);
		expect(deliver?.options?.removeOnFail).toBe(true);
	});

	it("never invites the collaborator when the grant was revoked", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx, updates, events } = buildCtx({
			findBenefitById: async () =>
				githubBenefit({ owner: "acme", repository: "widgets" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "GITHUB_REPOSITORY",
				status: "PENDING",
				attempts: 0,
			}),
			findBenefitGrantById: async (id: string) => ({
				id,
				benefit_id: BENEFIT_ID,
				customer_id: CUSTOMER_ID,
				status: "REVOKED",
			}),
			findBenefitOauthLink: async () => ({
				id: "bol_0001",
				customer_id: CUSTOMER_ID,
				provider: "GITHUB_REPOSITORY",
				external_id: String(GITHUB_USER_ID),
				external_username: GITHUB_LOGIN,
			}),
		});

		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "merchant-token",
			client,
		});
		await plugin.jobs?.().deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.addCollaborator).toHaveLength(0);
		expect(updates.find((u) => u.patch.status === "DELIVERED")).toBeUndefined();
		expect(events).toHaveLength(0);
	});

	it("invites the collaborator and marks the fulfillment DELIVERED", async () => {
		const { client, calls } = makeFakeClient();
		const sealedAccess = (
			await import("@/core/security/secret-box")
		).sealSecret("gho_user-access-token", SECRET);

		const { ctx, updates, events } = buildCtx({
			findBenefitById: async () =>
				githubBenefit({
					owner: "acme",
					repository: "widgets",
					permission: "push",
				}),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "GITHUB_REPOSITORY",
				status: "PENDING",
				attempts: 0,
			}),
			findBenefitOauthLink: async () => ({
				id: "bol_0001",
				customer_id: CUSTOMER_ID,
				provider: "GITHUB_REPOSITORY",
				external_id: String(GITHUB_USER_ID),
				external_username: GITHUB_LOGIN,
				access_token: sealedAccess,
			}),
		});

		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "merchant-token",
			client,
		});
		const jobs = plugin.jobs?.() as any;
		await jobs.deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.addCollaborator).toHaveLength(1);
		expect(calls.addCollaborator[0]).toMatchObject({
			owner: "acme",
			repo: "widgets",
			username: GITHUB_LOGIN,
			permission: "push",
			token: "merchant-token",
		});

		const delivered = updates.find((u) => u.patch.status === "DELIVERED");
		expect(delivered).toBeDefined();
		expect(delivered?.currentStatuses).toEqual(["PENDING", "FAILED"]);
		expect(delivered?.patch.external_ref).toBe(GITHUB_LOGIN);

		const deliveredEvent = events.find(
			(e) => e.type === "benefit_fulfillment.delivered",
		);
		expect(deliveredEvent).toBeDefined();
		expect(deliveredEvent?.object_type).toBe("benefit_fulfillment");
		expect(deliveredEvent?.object_id).toBe(FULFILLMENT_ID);
	});

	it("leaves the fulfillment PENDING and makes no API call when unlinked", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx, updates } = buildCtx({
			findBenefitById: async () =>
				githubBenefit({ owner: "acme", repository: "widgets" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "GITHUB_REPOSITORY",
				status: "PENDING",
				attempts: 0,
			}),
			findBenefitOauthLink: async () => null,
		});

		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "t",
			client,
		});
		const jobs = plugin.jobs?.() as any;
		await jobs.deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.addCollaborator).toHaveLength(0);
		expect(updates).toHaveLength(0);
	});

	it("marks the fulfillment FAILED and rethrows when the API call throws", async () => {
		const sealedAccess = (
			await import("@/core/security/secret-box")
		).sealSecret("gho_user-access-token", SECRET);
		const { client } = makeFakeClient({
			addCollaborator: async () => {
				throw new Error("github api 500");
			},
		});

		const { ctx, updates, events } = buildCtx({
			findBenefitById: async () =>
				githubBenefit({ owner: "acme", repository: "widgets" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "GITHUB_REPOSITORY",
				status: "PENDING",
				attempts: 1,
			}),
			findBenefitOauthLink: async () => ({
				id: "bol_0001",
				customer_id: CUSTOMER_ID,
				provider: "GITHUB_REPOSITORY",
				external_id: String(GITHUB_USER_ID),
				external_username: GITHUB_LOGIN,
				access_token: sealedAccess,
			}),
		});

		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "t",
			client,
		});
		const jobs = plugin.jobs?.() as any;

		await expect(
			jobs.deliver.handler(
				{
					benefitGrantId: GRANT_ID,
					benefitId: BENEFIT_ID,
					customerId: CUSTOMER_ID,
				},
				ctx,
			),
		).rejects.toThrow("github api 500");

		const failed = updates.find((u) => u.patch.status === "FAILED");
		expect(failed).toBeDefined();
		expect(failed?.currentStatuses).toEqual(["PENDING"]);
		expect(failed?.patch.attempts).toBe(2);
		expect(failed?.patch.last_error).toContain("github api 500");

		const failedEvent = events.find(
			(e) => e.type === "benefit_fulfillment.failed",
		);
		expect(failedEvent).toBeDefined();
		expect(failedEvent?.object_id).toBe(FULFILLMENT_ID);
		expect((failedEvent?.data as any)?.error?.message).toContain(
			"github api 500",
		);
	});

	it("is a no-op when the fulfillment is already DELIVERED", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx, updates } = buildCtx({
			findBenefitById: async () =>
				githubBenefit({ owner: "acme", repository: "widgets" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "GITHUB_REPOSITORY",
				status: "DELIVERED",
				attempts: 0,
			}),
			findBenefitOauthLink: async () => ({ external_username: GITHUB_LOGIN }),
		});

		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "t",
			client,
		});
		const jobs = plugin.jobs?.() as any;
		await jobs.deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.addCollaborator).toHaveLength(0);
		expect(updates).toHaveLength(0);
	});
});

describe("github deliver job transactions", () => {
	const linkedDeliver = (
		clientOverrides: Partial<GithubClient> = {},
		adapterOverrides: Record<string, unknown> = {},
		failEventType?: string,
	) => {
		const { client } = makeFakeClient(clientOverrides);
		const parts = buildCtx(
			{
				findBenefitById: async () =>
					githubBenefit({ owner: "acme", repository: "widgets" }),
				findBenefitFulfillmentByGrantAndProvider: async () => ({
					id: FULFILLMENT_ID,
					benefit_grant_id: GRANT_ID,
					provider: "GITHUB_REPOSITORY",
					status: "PENDING",
					attempts: 0,
				}),
				findBenefitOauthLink: async () => ({
					id: "bol_0001",
					customer_id: CUSTOMER_ID,
					provider: "GITHUB_REPOSITORY",
					external_id: String(GITHUB_USER_ID),
					external_username: GITHUB_LOGIN,
					access_token: sealSecret("gho_user-access-token", SECRET),
				}),
				...adapterOverrides,
			},
			{ failEventType },
		);
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "t",
			client,
		});
		const run = async () =>
			plugin.jobs?.().deliver.handler(
				{
					benefitGrantId: GRANT_ID,
					benefitId: BENEFIT_ID,
					customerId: CUSTOMER_ID,
				},
				parts.ctx,
			);
		return { ...parts, run };
	};

	const apiDown = {
		addCollaborator: async (): Promise<never> => {
			throw new Error("github api 500");
		},
	};

	it("commits the DELIVERED CAS, its event and one customer.state_changed in one transaction", async () => {
		const { run, commits, events } = linkedDeliver();

		await run();

		expect(commits).toEqual([
			[
				`bump:${CUSTOMER_ID}`,
				"event:customer.state_changed",
				"status:DELIVERED",
				"event:benefit_fulfillment.delivered",
			],
		]);
		expect(
			events.find((e) => e.type === "customer.state_changed"),
		).toMatchObject({
			object_type: "customer",
			object_id: CUSTOMER_ID,
			data: { customer_id: CUSTOMER_ID, version: 1 },
		});
	});

	it("commits the FAILED CAS, its event and one customer.state_changed in one transaction", async () => {
		const { run, commits } = linkedDeliver(apiDown);

		await expect(run()).rejects.toThrow("github api 500");

		expect(commits).toEqual([
			[
				`bump:${CUSTOMER_ID}`,
				"event:customer.state_changed",
				"status:FAILED",
				"event:benefit_fulfillment.failed",
			],
		]);
	});

	it("rolls back the DELIVERED CAS when the event write after it fails", async () => {
		const { run, commits, updates } = linkedDeliver(
			{},
			{},
			"benefit_fulfillment.delivered",
		);

		await expect(run()).rejects.toThrow(
			"forced benefit_fulfillment.delivered failure",
		);

		expect(updates.find((u) => u.patch.status === "DELIVERED")).toBeUndefined();
		expect(commits).toEqual([
			[
				`bump:${CUSTOMER_ID}`,
				"event:customer.state_changed",
				"status:FAILED",
				"event:benefit_fulfillment.failed",
			],
		]);
		expect(updates[0]?.patch.last_error).toBe(
			"forced benefit_fulfillment.delivered failure",
		);
	});

	it("rolls back the FAILED CAS when the event write after it fails and rethrows the delivery error", async () => {
		const { run, commits, updates, events } = linkedDeliver(
			apiDown,
			{},
			"benefit_fulfillment.failed",
		);

		await expect(run()).rejects.toThrow("github api 500");

		expect(commits).toEqual([]);
		expect(updates).toEqual([]);
		expect(events).toEqual([]);
	});

	it("writes no event and no state change when another run moved the fulfillment first", async () => {
		const { run, commits, events } = linkedDeliver(
			{},
			{ updateBenefitFulfillmentStatusIfCurrent: async () => null },
		);

		await run();

		expect(commits).toEqual([]);
		expect(events).toEqual([]);
	});
});

describe("github revoke job", () => {
	it("removes the collaborator (best-effort) for a linked customer", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx } = buildCtx({
			findBenefitOauthLink: async () => ({ external_username: GITHUB_LOGIN }),
			findBenefitById: async () =>
				githubBenefit({ owner: "acme", repository: "widgets" }),
		});

		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "merchant-token",
			client,
		});
		const jobs = plugin.jobs?.() as any;
		await jobs.revoke.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.removeCollaborator).toHaveLength(1);
		expect(calls.removeCollaborator[0]).toMatchObject({
			owner: "acme",
			repo: "widgets",
			username: GITHUB_LOGIN,
			token: "merchant-token",
		});
	});
});

describe("github onBenefitGranted hook", () => {
	it("creates a PENDING fulfillment and enqueues deliver for GITHUB_REPOSITORY benefits", async () => {
		const { client } = makeFakeClient();
		const { ctx, enqueued, created } = buildCtx({
			findBenefitFulfillmentByGrantAndProvider: async () => null,
		});

		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "t",
			client,
		});

		await plugin.hooks?.onBenefitGranted?.(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
				benefitType: "GITHUB_REPOSITORY",
			},
			ctx,
		);

		expect(created).toHaveLength(1);
		const deliver = enqueued.find((j) => j.name === "deliver");
		expect(deliver?.options).toMatchObject({
			jobId: `github-deliver-${GRANT_ID}`,
			attempts: 5,
		});
	});

	it("ignores non-GITHUB_REPOSITORY benefits", async () => {
		const { client } = makeFakeClient();
		const { ctx, enqueued, created } = buildCtx();

		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "t",
			client,
		});

		await plugin.hooks?.onBenefitGranted?.(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
				benefitType: "DISCORD",
			},
			ctx,
		);

		expect(created).toHaveLength(0);
		expect(enqueued).toHaveLength(0);
	});
});
