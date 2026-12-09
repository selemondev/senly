import { generateKeyPairSync } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import type { JobsOptions } from "bullmq";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { signBenefitPortalToken } from "@/core/benefits/benefit-portal-token";
import type { SenlyPluginContext } from "@/core/plugins";
import { github } from "@/core/plugins/github";
import type { GithubClient, GithubFetch } from "@/core/plugins/github/types";
import type {
	BenefitFulfillmentResponse,
	BenefitResponse,
	JsonValue,
} from "@/core/schemas";
import { isSealed, openSecret, sealSecret } from "@/core/security/secret-box";
import type { DBTransactionAdapter } from "@/core/types/db/adapter";
import { startFlow } from "@/test-support/oauth-flow";
import type { Fake } from "@/test-support/partial-fake";
import { partialFake } from "@/test-support/partial-fake";
import { createStagedTransaction } from "@/test-support/staged-transaction";

const SECRET = "instance-secret-with-plenty-of-entropy-0123456789";
const CUSTOMER_ID = "cus_01923f3a7c2e70008000000000000001";
const PORTAL_SESSION_ID = "bps_01923f3a-7c2e-7000-8000-000000000001";
const PORTAL_EXPIRES_AT = 4_102_444_800;
const portalTokenFor = (customerSecret: string) =>
	signBenefitPortalToken(
		{ sessionId: PORTAL_SESSION_ID, expiresAt: PORTAL_EXPIRES_AT },
		customerSecret,
	);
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
	listInvitations: unknown[];
	deleteInvitation: unknown[];
};

const makeFakeClient = (overrides: Partial<GithubClient> = {}) => {
	const calls: ClientCalls = {
		exchangeCode: [],
		getCurrentUser: [],
		addCollaborator: [],
		removeCollaborator: [],
		listInvitations: [],
		deleteInvitation: [],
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
			return { invited: true, invitationId: 99 };
		},
		removeCollaborator: async (input) => {
			calls.removeCollaborator.push(input);
		},
		listInvitations: async (input) => {
			calls.listInvitations.push(input);
			return [];
		},
		deleteInvitation: async (input) => {
			calls.deleteInvitation.push(input);
		},
		...overrides,
	};
	return { client, calls };
};

type EnqueuedJob = { name: string; payload: unknown; options?: JobsOptions };
type InternalAdapter = SenlyPluginContext["internalAdapter"];
type InternalAdapterOverrides = Fake<InternalAdapter>;
type FulfillmentPatch = Parameters<
	InternalAdapter["updateBenefitFulfillmentStatusIfCurrent"]
>[2];
type OauthLinkInput = Parameters<InternalAdapter["upsertBenefitOauthLink"]>[0];
type FulfillmentCreateInput = Parameters<
	InternalAdapter["createBenefitFulfillment"]
>[0];
type RecordedEvent = Parameters<InternalAdapter["createEvent"]>[0];
type AdapterUpdate = {
	id: string;
	currentStatuses: string[];
	patch: FulfillmentPatch;
};

type CtxParts = {
	ctx: SenlyPluginContext;
	enqueued: EnqueuedJob[];
	updates: AdapterUpdate[];
	upserts: OauthLinkInput[];
	created: FulfillmentCreateInput[];
	events: RecordedEvent[];
	commits: string[][];
};

const buildCtx = (
	adapterOverrides: InternalAdapterOverrides = {},
	{ failEventType }: { failEventType?: string } = {},
): CtxParts => {
	const enqueued: EnqueuedJob[] = [];
	const updates: AdapterUpdate[] = [];
	const upserts: OauthLinkInput[] = [];
	const created: FulfillmentCreateInput[] = [];
	const events: RecordedEvent[] = [];
	const tx = createStagedTransaction();
	let stateVersion = 0;

	const internalAdapter = partialFake<InternalAdapter>({
		findPortalSessionById: async (_kind, id) =>
			id === PORTAL_SESSION_ID
				? {
						id,
						customer_id: CUSTOMER_ID,
						expires_at: PORTAL_EXPIRES_AT,
						revoked_at: null,
					}
				: null,
		findCustomerById: async (id) =>
			id === CUSTOMER_ID ? { id, deleted_at: null } : null,
		updateBenefitFulfillmentStatusIfCurrent: async (
			id,
			currentStatuses,
			patch,
		) => {
			tx.write(`status:${patch.status}`, () =>
				updates.push({ id, currentStatuses, patch }),
			);
			return { id, ...patch };
		},
		upsertBenefitOauthLink: async (input) => {
			tx.write("upsert:link", () => upserts.push(input));
			return {
				id: "bol_0001",
				...input,
				expires_at: input.expires_at ? input.expires_at.getTime() : null,
			};
		},
		createBenefitFulfillment: async (input) => {
			created.push(input);
			return { id: FULFILLMENT_ID, ...input };
		},
		createEvent: async (input) => {
			if (input.type === failEventType) {
				throw new Error(`forced ${input.type} failure`);
			}
			tx.write(`event:${input.type}`, () => events.push(input));
			return { id: "evt_github_0001" };
		},
		bumpCustomerStateVersion: async (customerId) => {
			tx.write(`bump:${customerId}`, () => {});
			stateVersion += 1;
			return stateVersion;
		},
		findBenefitGrantById: async (id) => ({
			id,
			benefit_id: BENEFIT_ID,
			customer_id: CUSTOMER_ID,
			status: "GRANTED",
		}),
		findBenefitFulfillmentByGrantAndProvider: async () => null,
		...adapterOverrides,
	});

	const ctx = partialFake<SenlyPluginContext>({
		pluginId: "github",
		namespace: "github",
		appName: "Test",
		baseURL: "https://host/api/billing",
		version: "2026-11-26",
		secret: SECRET,
		options: { version: "2026-11-26" },
		adapter: {
			transaction: (callback) =>
				tx.adapter.transaction(() =>
					callback(partialFake<DBTransactionAdapter>({})),
				),
		},
		internalAdapter,
		runtimeEvents: { emit: <T>(event: T) => event },
		logger: {
			set() {},
			debug() {},
			info() {},
			warn() {},
			error() {},
		},
		rateLimit: () => passthrough,
		jobs: {
			enqueue: async <Payload>(
				name: string,
				payload: Payload,
				options?: JobsOptions,
			) => {
				enqueued.push({ name, payload, options });
				return null;
			},
		},
	});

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

const githubBenefit = (props: BenefitResponse["properties"]) => ({
	id: BENEFIT_ID,
	type: "GITHUB_REPOSITORY" as const,
	slug: "github",
	name: "Private repo",
	properties: props,
});

const expectResponse = async <T>(call: Promise<T>): Promise<Response> => {
	const value = await call;
	if (!(value instanceof Response)) {
		throw new Error("expected a Response");
	}
	return value;
};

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

		const portalToken = portalTokenFor(SECRET);
		const { state, headers } = startFlow(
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
		const res = await expectResponse(
			endpoint({
				query: { code: "auth-code", state },
				headers,
				context: { options: { version: "2026-11-26" } },
				asResponse: true,
			}),
		);

		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe(
			`https://host/benefits/${portalToken}?connected=github`,
		);

		expect(calls.exchangeCode).toHaveLength(1);
		expect(calls.getCurrentUser).toEqual(["gho_user-access-token"]);

		expect(upserts).toHaveLength(1);
		const link = upserts[0]!;
		expect(link.external_id).toBe(String(GITHUB_USER_ID));
		expect(link.external_username).toBe(GITHUB_LOGIN);
		expect(link.refresh_token).toBeNull();
		const sealedToken = link.access_token ?? "";
		expect(isSealed(sealedToken)).toBe(true);
		expect(sealedToken).not.toBe("gho_user-access-token");
		expect(openSecret(sealedToken, SECRET)).toBe("gho_user-access-token");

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
		const portalToken = portalTokenFor(SECRET);
		const { state, headers } = startFlow(
			{
				portalToken,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing GitHub endpoints");
		const res = await expectResponse(
			endpointTree.oauthCallback({
				query: { code: "auth-code", state },
				headers,
				context: { options: { version: "2026-11-26" } },
				asResponse: true,
			}),
		);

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
		const portalToken = portalTokenFor(SECRET);
		const { state, headers } = startFlow(
			{
				portalToken,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing GitHub endpoints");
		const res = await expectResponse(
			endpointTree.oauthCallback({
				query: { code: "auth-code", state },
				headers,
				context: { options: { version: "2026-11-26" } },
				asResponse: true,
			}),
		);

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
		const res = await expectResponse(
			endpoint({
				query: { code: "auth-code", state: "not-a-valid-signed-state" },
				context: { options: { version: "2026-11-26" } },
				asResponse: true,
			}),
		);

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

		const portalToken = portalTokenFor(SECRET);
		const { state: staleState, headers } = startFlow(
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
		const res = await expectResponse(
			endpoint({
				query: { code: "auth-code", state: staleState },
				headers,
				context: { options: { version: "2026-11-26" } },
				asResponse: true,
			}),
		);

		expect(res.status).toBe(400);
		expect(upserts).toHaveLength(0);
	});
});

describe("GitHub OAuth browser binding", () => {
	const setup = () => {
		const { client, calls } = makeFakeClient();
		const { ctx, upserts } = buildCtx({
			findBenefitFulfillmentsByCustomer: async () => [],
		});
		const plugin = github({
			clientId: "client-123",
			clientSecret: "secret-abc",
			token: "merchant-token",
			client,
		});
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing GitHub endpoints");
		const portalToken = portalTokenFor(SECRET);
		const callback = (
			state: string,
			headers?: Headers,
			code: string | null = "auth-code",
		) =>
			expectResponse(
				endpointTree.oauthCallback({
					query: { code: code ?? undefined, state },
					headers,
					context: { options: { version: "2026-11-26" } },
					asResponse: true,
				}),
			);
		return { endpointTree, portalToken, callback, calls, upserts };
	};

	it("sets a nonce cookie on connect and signs a state that only that cookie completes", async () => {
		const { endpointTree, portalToken, callback, upserts } = setup();
		const res = await expectResponse(
			endpointTree.connect({
				query: { token: portalToken },
				context: { options: { version: "2026-11-26" } },
				asResponse: true,
			}),
		);

		expect(res.status).toBe(302);
		const setCookie = res.headers.get("Set-Cookie") ?? "";
		expect(setCookie).toMatch(/^senly_oauth_github_repository=[\w-]{20,};/);
		expect(setCookie).toContain("HttpOnly");
		expect(setCookie).toContain("Secure");
		expect(setCookie).toContain("SameSite=Lax");
		expect(setCookie).toContain("Path=/api/billing/github/oauth/callback");
		const state = new URL(res.headers.get("Location") ?? "").searchParams.get(
			"state",
		);
		expect(state).toBeTruthy();

		const cookie = setCookie.split(";")[0] ?? "";
		const replay = await callback(state ?? "", new Headers());
		expect(replay.status).toBe(400);
		expect(upserts).toHaveLength(0);

		const original = await callback(state ?? "", new Headers({ cookie }));
		expect(original.status).toBe(302);
		expect(upserts).toHaveLength(1);
	});

	it("rejects a valid state replayed from a browser without the cookie", async () => {
		const { portalToken, callback, calls, upserts } = setup();
		const { state } = startFlow(
			{
				portalToken,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);

		const res = await callback(state, new Headers());

		expect(res.status).toBe(400);
		expect(calls.exchangeCode).toHaveLength(0);
		expect(upserts).toHaveLength(0);
		expect(res.headers.get("Set-Cookie")).toBeNull();
	});

	it("rejects a valid state replayed from a browser holding another flow's cookie", async () => {
		const { portalToken, callback, calls, upserts } = setup();
		const nowSeconds = Math.floor(Date.now() / 1000);
		const victim = startFlow(
			{ portalToken, provider: "GITHUB_REPOSITORY", nowSeconds },
			SECRET,
		);
		const attacker = startFlow(
			{ portalToken, provider: "GITHUB_REPOSITORY", nowSeconds },
			SECRET,
		);

		const res = await callback(victim.state, attacker.headers);

		expect(res.status).toBe(400);
		expect(calls.exchangeCode).toHaveLength(0);
		expect(upserts).toHaveLength(0);
	});

	it("completes for the original browser and clears the nonce cookie", async () => {
		const { portalToken, callback, calls, upserts } = setup();
		const { state, headers } = startFlow(
			{
				portalToken,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);

		const res = await callback(state, headers);

		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe(
			`https://host/benefits/${portalToken}?connected=github`,
		);
		expect(res.headers.get("Set-Cookie")).toMatch(
			/^senly_oauth_github_repository=; Max-Age=0;/,
		);
		expect(calls.exchangeCode).toHaveLength(1);
		expect(upserts).toHaveLength(1);
	});
	it("leaves the cookie alone when the state is garbage", async () => {
		const { callback, calls, upserts } = setup();

		const res = await callback(
			"not-a-valid-signed-state",
			new Headers({ cookie: "senly_oauth_github_repository=in-flight-nonce" }),
		);

		expect(res.status).toBe(400);
		expect(res.headers.get("Set-Cookie")).toBeNull();
		expect(calls.exchangeCode).toHaveLength(0);
		expect(upserts).toHaveLength(0);
	});

	it("redirects a provider denial to the connect-failed page and clears the cookie", async () => {
		const { portalToken, callback, calls, upserts } = setup();
		const { state, headers } = startFlow(
			{
				portalToken,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);

		const res = await callback(state, headers, null);

		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe(
			`https://host/benefits/${portalToken}?error=github_connect_failed`,
		);
		expect(res.headers.get("Set-Cookie")).toMatch(
			/^senly_oauth_github_repository=; Max-Age=0;/,
		);
		expect(calls.exchangeCode).toHaveLength(0);
		expect(upserts).toHaveLength(0);
	});

	it("rejects a provider denial whose state does not match the browser", async () => {
		const { portalToken, callback } = setup();
		const { state } = startFlow(
			{
				portalToken,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);

		const res = await callback(state, new Headers(), null);

		expect(res.status).toBe(400);
		expect(res.headers.get("Set-Cookie")).toBeNull();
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
		await plugin.jobs?.().deliver.handler(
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
		expect(delivered?.currentStatuses).toEqual([
			"PENDING",
			"REVOCATION_REQUIRED",
			"FAILED",
		]);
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
		await plugin.jobs?.().deliver.handler(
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

		await expect(
			plugin.jobs?.().deliver.handler(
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
		expect(failedEvent?.data).toMatchObject({
			error: { message: expect.stringContaining("github api 500") },
		});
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
		await plugin.jobs?.().deliver.handler(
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
		adapterOverrides: InternalAdapterOverrides = {},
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
		await plugin.jobs?.().revoke.handler(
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

const PAYLOAD = {
	benefitGrantId: GRANT_ID,
	benefitId: BENEFIT_ID,
	customerId: CUSTOMER_ID,
};
const DAY_MS = 24 * 60 * 60 * 1000;
const LINK = {
	id: "bol_0001",
	customer_id: CUSTOMER_ID,
	provider: "GITHUB_REPOSITORY" as const,
	external_id: String(GITHUB_USER_ID),
	external_username: GITHUB_LOGIN,
};

type StoredDeliveryMetadata = {
	owner: string;
	repository: string;
	permission: string | null;
	login: string;
	invited: boolean;
	invitation_id: number | null;
	invited_at: string | null;
	preexisting: boolean;
};

const fulfillmentRow = (
	overrides: Fake<BenefitFulfillmentResponse> = {},
): Fake<BenefitFulfillmentResponse> => ({
	id: FULFILLMENT_ID,
	benefit_grant_id: GRANT_ID,
	provider: "GITHUB_REPOSITORY",
	status: "PENDING",
	attempts: 0,
	metadata: null,
	...overrides,
});

const storedMetadata = (
	overrides: Partial<StoredDeliveryMetadata> = {},
): StoredDeliveryMetadata => ({
	owner: "acme",
	repository: "widgets",
	permission: "push",
	login: GITHUB_LOGIN,
	invited: true,
	invitation_id: 99,
	invited_at: new Date().toISOString(),
	preexisting: false,
	...overrides,
});

type JobName = "deliver" | "revoke";
const runJob = (
	plugin: ReturnType<typeof github>,
	name: JobName,
	ctx: SenlyPluginContext,
) =>
	name === "deliver"
		? plugin.jobs?.().deliver.handler(PAYLOAD, ctx)
		: plugin.jobs?.().revoke.handler(PAYLOAD, ctx);

const jsonResponse = (status: number, body?: JsonValue) =>
	new Response(body === undefined ? null : JSON.stringify(body), { status });

type ApiCall = { method: string; path: string; authorization: string };
const stubGithubApi = (routes: Record<string, () => Response>): ApiCall[] => {
	const calls: ApiCall[] = [];
	vi.stubGlobal(
		"fetch",
		async (
			url: string,
			init?: { method?: string; headers?: Record<string, string> },
		) => {
			const method = init?.method ?? "GET";
			const path = new URL(url).pathname;
			calls.push({
				method,
				path,
				authorization: init?.headers?.Authorization ?? "",
			});
			const route = routes[`${method} ${path}`];
			return route ? route() : jsonResponse(404, { message: "Not Found" });
		},
	);
	return calls;
};

const rejection = async <T>(
	promise: Promise<T> | undefined,
): Promise<Error> => {
	try {
		await promise;
	} catch (thrown) {
		const cause = thrown instanceof EndpointError ? thrown.cause : thrown;
		if (cause instanceof Error) return cause;
		throw new Error(`expected an Error rejection, got ${String(cause)}`);
	}
	throw new Error("expected a rejection");
};

const apiRepository = (
	owner: string,
	name: string,
	ownerType: "Organization" | "User",
	admin = true,
) => ({
	name,
	private: true,
	owner: { login: owner, type: ownerType },
	permissions: { admin },
});

const appPrivateKey = () =>
	generateKeyPairSync("rsa", {
		modulusLength: 2048,
		privateKeyEncoding: { type: "pkcs8", format: "pem" },
		publicKeyEncoding: { type: "spki", format: "pem" },
	}).privateKey;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("github options", () => {
	it("init rejects both token and app", () => {
		const { ctx } = buildCtx();
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "t",
			app: { id: "1", privateKey: appPrivateKey() },
		});
		expect(() => plugin.init?.(ctx)).toThrow(/exactly one of `token`/);
	});

	it("init rejects neither token nor app", () => {
		const { ctx } = buildCtx();
		const plugin = github({ clientId: "c", clientSecret: "s" });
		expect(() => plugin.init?.(ctx)).toThrow(/exactly one of `token`/);
	});

	it("init accepts a token alone or an app alone", () => {
		const { ctx } = buildCtx();
		expect(() =>
			github({ clientId: "c", clientSecret: "s", token: "t" }).init?.(ctx),
		).not.toThrow();
		expect(() =>
			github({
				clientId: "c",
				clientSecret: "s",
				app: { id: "1", privateKey: appPrivateKey() },
			}).init?.(ctx),
		).not.toThrow();
	});
});

describe("github deliver job metadata and invitations", () => {
	const deliverWith = (
		clientOverrides: Partial<GithubClient> = {},
		adapterOverrides: InternalAdapterOverrides = {},
	) => {
		const { client, calls } = makeFakeClient(clientOverrides);
		const parts = buildCtx({
			findBenefitById: async () =>
				githubBenefit({
					owner: "acme",
					repository: "widgets",
					permission: "push",
				}),
			findBenefitFulfillmentByGrantAndProvider: async () => fulfillmentRow(),
			findBenefitOauthLink: async () => LINK,
			...adapterOverrides,
		});
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "merchant-token",
			client,
		});
		return { ...parts, calls, run: () => runJob(plugin, "deliver", parts.ctx) };
	};

	it("records the repository, login and invitation on the DELIVERED fulfillment", async () => {
		const { run, updates } = deliverWith();

		await run();

		const delivered = updates.find((u) => u.patch.status === "DELIVERED");
		expect(delivered?.patch.metadata).toEqual({
			owner: "acme",
			repository: "widgets",
			permission: "push",
			login: GITHUB_LOGIN,
			invited: true,
			invitation_id: 99,
			invited_at: expect.any(String),
			preexisting: false,
		});
		// SAFETY: expect(delivered?.patch.metadata).toEqual(...) above asserts metadata has invited_at string.
		const metadata = delivered?.patch.metadata as
			| { invited_at: string }
			| undefined;
		const invitedAt = Date.parse(metadata?.invited_at ?? "");
		expect(Math.abs(Date.now() - invitedAt)).toBeLessThan(60_000);
	});

	it("records preexisting access when GitHub answers 204", async () => {
		const { run, updates } = deliverWith({
			addCollaborator: async () => ({ invited: false, invitationId: null }),
		});

		await run();

		expect(
			updates.find((u) => u.patch.status === "DELIVERED")?.patch.metadata,
		).toMatchObject({
			invited: false,
			invitation_id: null,
			invited_at: null,
			preexisting: true,
		});
	});

	it("does not mark access preexisting when an earlier Senly invitation was accepted", async () => {
		const { run, updates } = deliverWith(
			{ addCollaborator: async () => ({ invited: false, invitationId: null }) },
			{
				findBenefitFulfillmentByGrantAndProvider: async () =>
					fulfillmentRow({ status: "FAILED", metadata: storedMetadata() }),
			},
		);

		await run();

		expect(
			updates.find((u) => u.patch.status === "DELIVERED")?.patch.metadata,
		).toMatchObject({ preexisting: false });
	});

	it("deletes the login's expired invitation before inviting again", async () => {
		const order: string[] = [];
		const { run, calls } = deliverWith({
			listInvitations: async () => [
				{ id: 5, login: "ADA", expired: true, createdAt: "2026-01-01" },
				{ id: 6, login: "bob", expired: true, createdAt: "2026-01-01" },
				{ id: 7, login: "ada", expired: false, createdAt: "2026-01-01" },
			],
			deleteInvitation: async (input) => {
				calls.deleteInvitation.push(input);
				order.push(`delete:${input.invitationId}`);
			},
			addCollaborator: async () => {
				order.push("invite");
				return { invited: true, invitationId: 8 };
			},
		});

		await run();

		expect(order).toEqual(["delete:5", "invite"]);
		expect(calls.deleteInvitation[0]).toMatchObject({
			owner: "acme",
			repo: "widgets",
			invitationId: 5,
			token: "merchant-token",
		});
	});

	it("refreshes only last_error when a retry fails again on a FAILED fulfillment", async () => {
		const writes: FulfillmentPatch[] = [];
		const { run, events } = deliverWith(
			{
				addCollaborator: async () => {
					throw new Error("github api 502");
				},
			},
			{
				findBenefitFulfillmentByGrantAndProvider: async () =>
					fulfillmentRow({ status: "FAILED", attempts: 1 }),
				updateBenefitFulfillmentStatusIfCurrent: async (
					id,
					currentStatuses,
					patch,
				) => {
					if (!currentStatuses.some((status) => status === "FAILED"))
						return null;
					writes.push(patch);
					return { id, ...patch };
				},
			},
		);

		await expect(run()).rejects.toThrow("github api 502");

		expect(writes).toEqual([
			{ status: "FAILED", last_error: "github api 502" },
		]);
		expect(
			events.filter((e) => e.type === "benefit_fulfillment.failed"),
		).toEqual([]);
	});

	it("counts one attempt and emits one failed event on the PENDING to FAILED transition", async () => {
		const { run, updates, events } = deliverWith({
			addCollaborator: async () => {
				throw new Error("github api 502");
			},
		});

		await expect(run()).rejects.toThrow("github api 502");

		expect(updates).toEqual([
			{
				id: FULFILLMENT_ID,
				currentStatuses: ["PENDING"],
				patch: { status: "FAILED", last_error: "github api 502", attempts: 1 },
			},
		]);
		expect(
			events.filter((e) => e.type === "benefit_fulfillment.failed"),
		).toHaveLength(1);
	});

	it("keeps the invite result on FAILED when only the DELIVERED write failed, so a 204 retry is not preexisting", async () => {
		const { client } = makeFakeClient();
		const first = buildCtx(
			{
				findBenefitById: async () =>
					githubBenefit({
						owner: "acme",
						repository: "widgets",
						permission: "push",
					}),
				findBenefitFulfillmentByGrantAndProvider: async () => fulfillmentRow(),
				findBenefitOauthLink: async () => LINK,
			},
			{ failEventType: "benefit_fulfillment.delivered" },
		);
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "merchant-token",
			client,
		});

		await expect(runJob(plugin, "deliver", first.ctx)).rejects.toThrow(
			"forced benefit_fulfillment.delivered failure",
		);

		const failed = first.updates.find((u) => u.patch.status === "FAILED");
		expect(failed?.patch.metadata).toEqual({
			owner: "acme",
			repository: "widgets",
			permission: "push",
			login: GITHUB_LOGIN,
			invited: true,
			invitation_id: 99,
			invited_at: expect.any(String),
			preexisting: false,
		});

		const { client: acceptedClient } = makeFakeClient({
			addCollaborator: async () => ({ invited: false, invitationId: null }),
		});
		const retry = buildCtx({
			findBenefitById: async () =>
				githubBenefit({
					owner: "acme",
					repository: "widgets",
					permission: "push",
				}),
			findBenefitFulfillmentByGrantAndProvider: async () =>
				fulfillmentRow({
					status: "FAILED",
					attempts: 1,
					metadata: failed?.patch.metadata,
				}),
			findBenefitOauthLink: async () => LINK,
		});
		await runJob(
			github({
				clientId: "c",
				clientSecret: "s",
				token: "merchant-token",
				client: acceptedClient,
			}),
			"deliver",
			retry.ctx,
		);

		expect(
			retry.updates.find((u) => u.patch.status === "DELIVERED")?.patch.metadata,
		).toMatchObject({ invited: false, preexisting: false });
	});

	it("re-sends an expired invitation on a DELIVERED fulfillment to the stored repository", async () => {
		const { run, calls, updates, events } = deliverWith(
			{
				listInvitations: async () => [
					{ id: 99, login: GITHUB_LOGIN, expired: true, createdAt: "x" },
				],
				addCollaborator: async (input) => {
					calls.addCollaborator.push(input);
					return { invited: true, invitationId: 123 };
				},
			},
			{
				findBenefitById: async () =>
					githubBenefit({ owner: "acme", repository: "gadgets" }),
				findBenefitFulfillmentByGrantAndProvider: async () =>
					fulfillmentRow({
						status: "DELIVERED",
						metadata: storedMetadata({
							invited_at: new Date(Date.now() - 8 * DAY_MS).toISOString(),
						}),
					}),
			},
		);

		await run();

		expect(calls.deleteInvitation).toEqual([
			expect.objectContaining({ repo: "widgets", invitationId: 99 }),
		]);
		expect(calls.addCollaborator).toEqual([
			expect.objectContaining({
				owner: "acme",
				repo: "widgets",
				permission: "push",
			}),
		]);
		expect(updates).toHaveLength(1);
		expect(updates[0]?.currentStatuses).toEqual(["DELIVERED"]);
		expect(updates[0]?.patch).toMatchObject({
			status: "DELIVERED",
			metadata: { invitation_id: 123, repository: "widgets" },
		});
		expect(
			events.filter((e) => e.type === "benefit_fulfillment.delivered"),
		).toHaveLength(0);
	});

	it("invites again on resend when an earlier attempt already deleted the expired invitation", async () => {
		const { run, calls, updates } = deliverWith(
			{},
			{
				findBenefitFulfillmentByGrantAndProvider: async () =>
					fulfillmentRow({
						status: "DELIVERED",
						metadata: storedMetadata({
							invited_at: new Date(Date.now() - 8 * DAY_MS).toISOString(),
						}),
					}),
			},
		);

		await run();

		expect(calls.listInvitations).toHaveLength(1);
		expect(calls.addCollaborator).toEqual([
			expect.objectContaining({ owner: "acme", repo: "widgets" }),
		]);
		expect(updates[0]?.currentStatuses).toEqual(["DELIVERED"]);
	});

	it("leaves a DELIVERED fulfillment alone while a live invitation waits for the customer", async () => {
		const { run, calls, updates } = deliverWith(
			{
				listInvitations: async () => [
					{ id: 100, login: GITHUB_LOGIN, expired: false, createdAt: "x" },
				],
			},
			{
				findBenefitFulfillmentByGrantAndProvider: async () =>
					fulfillmentRow({
						status: "DELIVERED",
						metadata: storedMetadata({
							invited_at: new Date(Date.now() - 8 * DAY_MS).toISOString(),
						}),
					}),
			},
		);

		await run();

		expect(calls.addCollaborator).toHaveLength(0);
		expect(updates).toHaveLength(0);
	});

	it("sends client and credential calls to apiBase through fetchImpl", async () => {
		const urls: string[] = [];
		const fetchImpl: GithubFetch = async (url, init) => {
			urls.push(`${init?.method ?? "GET"} ${url}`);
			const status = url.endsWith("/invitations?per_page=100") ? 200 : 201;
			const body = status === 200 ? [] : { id: 5 };
			return {
				status,
				ok: true,
				text: async () => JSON.stringify(body),
				json: async () => body,
			};
		};
		const { ctx } = buildCtx({
			findBenefitById: async () =>
				githubBenefit({ owner: "acme", repository: "widgets" }),
			findBenefitFulfillmentByGrantAndProvider: async () => fulfillmentRow(),
			findBenefitOauthLink: async () => LINK,
		});
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "merchant-token",
			apiBase: "https://ghe.example/api/v3",
			fetchImpl,
		});

		await runJob(plugin, "deliver", ctx);
		await expect(
			rejection(
				plugin.validateBenefit?.({
					type: "GITHUB_REPOSITORY",
					properties: { owner: "acme", repository: "widgets" },
				}),
			),
		).resolves.toBeDefined();

		expect(urls).toEqual([
			"GET https://ghe.example/api/v3/repos/acme/widgets/invitations?per_page=100",
			"PUT https://ghe.example/api/v3/repos/acme/widgets/collaborators/ada",
			"GET https://ghe.example/api/v3/repos/acme/widgets",
		]);
	});

	it("invites with a GitHub App installation token", async () => {
		const apiCalls = stubGithubApi({
			"GET /repos/acme/widgets/installation": () =>
				jsonResponse(200, { id: 7, permissions: { administration: "write" } }),
			"POST /app/installations/7/access_tokens": () =>
				jsonResponse(201, {
					token: "ghs_installation",
					expires_at: new Date(Date.now() + 60 * 60_000).toISOString(),
				}),
		});
		const { client, calls } = makeFakeClient();
		const { ctx } = buildCtx({
			findBenefitById: async () =>
				githubBenefit({ owner: "acme", repository: "widgets" }),
			findBenefitFulfillmentByGrantAndProvider: async () => fulfillmentRow(),
			findBenefitOauthLink: async () => LINK,
		});
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			app: { id: "12345", privateKey: appPrivateKey() },
			client,
		});

		await runJob(plugin, "deliver", ctx);

		expect(calls.listInvitations[0]).toMatchObject({
			token: "ghs_installation",
		});
		expect(calls.addCollaborator[0]).toMatchObject({
			token: "ghs_installation",
		});
		expect(apiCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
			"GET /repos/acme/widgets/installation",
			"POST /app/installations/7/access_tokens",
		]);
	});
});

describe("github reconnect", () => {
	it("re-enqueues delivery for a DELIVERED fulfillment whose invitation is older than 7 days", async () => {
		const { client } = makeFakeClient();
		const { ctx, enqueued } = buildCtx({
			findBenefitFulfillmentsByCustomer: async () => [
				fulfillmentRow({
					benefit_grant_id: "bgr_stale",
					status: "DELIVERED",
					metadata: storedMetadata({
						invited_at: new Date(Date.now() - 8 * DAY_MS).toISOString(),
					}),
				}),
				fulfillmentRow({
					benefit_grant_id: "bgr_fresh",
					status: "DELIVERED",
					metadata: storedMetadata(),
				}),
				fulfillmentRow({
					benefit_grant_id: "bgr_accepted",
					status: "DELIVERED",
					metadata: storedMetadata({
						invited: false,
						invitation_id: null,
						invited_at: null,
						preexisting: true,
					}),
				}),
			],
		});
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "t",
			client,
		});
		const portalToken = portalTokenFor(SECRET);
		const { state, headers } = startFlow(
			{
				portalToken,
				provider: "GITHUB_REPOSITORY",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing GitHub endpoints");

		await endpointTree.oauthCallback({
			query: { code: "auth-code", state },
			headers,
			context: { options: { version: "2026-11-26" } },
			asResponse: true,
		});

		expect(enqueued.filter((j) => j.name === "deliver")).toEqual([
			expect.objectContaining({
				payload: expect.objectContaining({ benefitGrantId: "bgr_stale" }),
			}),
		]);
	});
});

describe("github revoke job from delivery metadata", () => {
	const revokeWith = (
		clientOverrides: Partial<GithubClient> = {},
		adapterOverrides: InternalAdapterOverrides = {},
	) => {
		const { client, calls } = makeFakeClient(clientOverrides);
		const parts = buildCtx({
			findBenefitById: async () =>
				githubBenefit({ owner: "acme", repository: "gadgets" }),
			findBenefitOauthLink: async () => null,
			findBenefitFulfillmentByGrantAndProvider: async () =>
				fulfillmentRow({ metadata: storedMetadata({ invited: false }) }),
			...adapterOverrides,
		});
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "merchant-token",
			client,
		});
		return {
			...parts,
			calls,
			plugin,
			run: () => runJob(plugin, "revoke", parts.ctx),
		};
	};

	it("removes the collaborator from the delivered repository, not the benefit's current one", async () => {
		const { run, calls } = revokeWith();

		await run();

		expect(calls.removeCollaborator).toEqual([
			{
				owner: "acme",
				repo: "widgets",
				username: GITHUB_LOGIN,
				token: "merchant-token",
			},
		]);
	});

	it("cancels a pending invitation instead of removing a collaborator", async () => {
		const { run, calls } = revokeWith(
			{
				listInvitations: async () => [
					{ id: 99, login: GITHUB_LOGIN, expired: false, createdAt: "x" },
				],
			},
			{
				findBenefitFulfillmentByGrantAndProvider: async () =>
					fulfillmentRow({ metadata: storedMetadata() }),
			},
		);

		await run();

		expect(calls.deleteInvitation).toEqual([
			{
				owner: "acme",
				repo: "widgets",
				invitationId: 99,
				token: "merchant-token",
			},
		]);
		expect(calls.removeCollaborator).toHaveLength(0);
	});

	it("leaves access the customer had before the benefit", async () => {
		const { run, calls } = revokeWith(
			{},
			{
				findBenefitOauthLink: async () => LINK,
				findBenefitFulfillmentByGrantAndProvider: async () =>
					fulfillmentRow({
						metadata: storedMetadata({
							invited: false,
							invitation_id: null,
							invited_at: null,
							preexisting: true,
						}),
					}),
			},
		);

		await run();

		expect(calls.listInvitations).toHaveLength(0);
		expect(calls.removeCollaborator).toHaveLength(0);
		expect(calls.deleteInvitation).toHaveLength(0);
	});

	it("rethrows a GitHub error and records it as last_error on a row the sweep no longer retries", async () => {
		const { run, updates, events } = revokeWith(
			{
				removeCollaborator: async () => {
					throw new Error("github api 500");
				},
			},
			{
				findBenefitFulfillmentByGrantAndProvider: async () =>
					fulfillmentRow({
						attempts: 2,
						metadata: storedMetadata({ invited: false }),
					}),
			},
		);

		await expect(run()).rejects.toThrow("github api 500");

		expect(updates).toEqual([
			{
				id: FULFILLMENT_ID,
				currentStatuses: ["PENDING", "FAILED"],
				patch: {
					status: "FAILED",
					last_error: "Revoke failed: github api 500",
					attempts: 10,
				},
			},
		]);
		expect(
			events.filter((e) => String(e.type).startsWith("benefit_fulfillment.")),
		).toHaveLength(0);
	});

	it("retries with exponential backoff", () => {
		const { plugin } = revokeWith();
		expect(plugin.jobs?.().revoke.options).toMatchObject({
			attempts: 5,
			backoff: { type: "exponential", delay: 5_000 },
		});
	});
});

describe("github listRepositories endpoint", () => {
	const listWith = () => {
		const { ctx } = buildCtx();
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "merchant-token",
		});
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing GitHub endpoints");
		// SAFETY: listRepositories takes no query or body; only the versioned context is required.
		return endpointTree.listRepositories({
			context: { options: { version: "2026-11-26" } },
		} as never);
	};

	it("lists the administrable repositories with owner type and paid plan", async () => {
		stubGithubApi({
			"GET /user/repos": () =>
				jsonResponse(200, [
					apiRepository("ada", "dotfiles", "User"),
					apiRepository("acme", "widgets", "Organization"),
					apiRepository("acme", "readonly", "Organization", false),
				]),
			"GET /orgs/acme": () => jsonResponse(200, { plan: { name: "team" } }),
		});

		await expect(listWith()).resolves.toEqual({
			object: "list",
			data: [
				{
					owner: "acme",
					name: "widgets",
					private: true,
					owner_type: "Organization",
					paid_plan: true,
				},
				{
					owner: "ada",
					name: "dotfiles",
					private: true,
					owner_type: "User",
					paid_plan: null,
				},
			],
			url: "/github/internal/repositories",
		});
	});

	it("throws GITHUB_REPOSITORIES_UNAVAILABLE with GitHub's status and no token", async () => {
		stubGithubApi({
			"GET /user/repos": () =>
				jsonResponse(401, { message: "Bad credentials" }),
		});

		const error = await rejection(listWith());

		expect(error).toBeInstanceOf(ApiError);
		expect(error).toMatchObject({
			errorCode: "GITHUB_REPOSITORIES_UNAVAILABLE",
			statusCode: 502,
		});
		expect(error.message).toContain("401");
		expect(error.message).not.toContain("merchant-token");
	});
});

describe("github validateBenefit", () => {
	const validate = (
		type: string,
		properties: BenefitResponse["properties"],
	) => {
		const plugin = github({
			clientId: "c",
			clientSecret: "s",
			token: "merchant-token",
		});
		return plugin.validateBenefit?.({ type, properties });
	};

	it("rejects a repository owned by a personal account", async () => {
		stubGithubApi({
			"GET /repos/ada/dotfiles": () =>
				jsonResponse(200, apiRepository("ada", "dotfiles", "User")),
		});

		const error = await rejection(
			validate("GITHUB_REPOSITORY", { owner: "ada", repository: "dotfiles" }),
		);

		expect(error).toMatchObject({
			errorCode: "BENEFIT_INVALID_PROPERTIES",
			statusCode: 422,
		});
		expect(error.message).toContain("personal account");
	});

	it("rejects a repository the credential cannot administer", async () => {
		stubGithubApi({});

		const error = await rejection(
			validate("GITHUB_REPOSITORY", { owner: "acme", repository: "secret" }),
		);

		expect(error).toMatchObject({
			errorCode: "BENEFIT_INVALID_PROPERTIES",
			statusCode: 422,
		});
		expect(error.message).toContain("acme/secret");
	});

	it("accepts an administrable organization repository", async () => {
		stubGithubApi({
			"GET /repos/acme/widgets": () =>
				jsonResponse(200, apiRepository("acme", "widgets", "Organization")),
			"GET /orgs/acme": () => jsonResponse(200, { plan: { name: "free" } }),
		});

		await expect(
			validate("GITHUB_REPOSITORY", { owner: "acme", repository: "widgets" }),
		).resolves.toBeUndefined();
	});

	it("ignores other benefit types", async () => {
		const apiCalls = stubGithubApi({});

		await validate("CUSTOM", {});

		expect(apiCalls).toHaveLength(0);
	});
});
