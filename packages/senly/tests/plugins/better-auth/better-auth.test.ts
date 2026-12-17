import { sign } from "@senly/webhooks";
import { createRouter } from "better-call";
import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type {
	PluginNamespacesFromPlugins,
	SenlyPluginContext,
} from "@/core/plugins";
import { betterAuth, deriveCustomerNames } from "@/core/plugins/better-auth";
import { betterAuthErrors } from "@/core/plugins/better-auth/errors";
import type { BetterAuthLike } from "@/core/plugins/better-auth/types";
import { collectPluginGraph } from "@/core/plugins/collect";
import { validatePluginGraph } from "@/core/plugins/validate";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";

const fakeAuth: BetterAuthLike = {
	api: {
		getSession: async () => null,
	},
};

describe("betterAuth plugin manifest", () => {
	const plugin = betterAuth({ auth: fakeAuth, webhookSecret: "shh" });

	it("declares the expected contributions", () => {
		expect(plugin.id).toBe("better-auth");
		expect(plugin.version).toBe("1.0.0");
		expect(Object.keys(plugin.schema?.tables ?? {})).toEqual([
			"customerAuthLinks",
		]);
		expect(
			Object.values(plugin.events ?? {}).map((event) => event.name),
		).toEqual([
			"better_auth.customer_linked",
			"better_auth.subject_unlinked",
			"better_auth.customer_synced",
		]);
		expect(plugin.middlewares).toHaveLength(1);
		expect(plugin.middlewares?.[0]?.path).toBe("/better-auth/webhooks/*");
		expect(plugin.endpoints).toBeInstanceOf(Function);
		expect(plugin.jobs).toBeInstanceOf(Function);
		expect(plugin.init).toBeInstanceOf(Function);
	});

	it("passes whole-graph validation against core tables and events", () => {
		const graph = collectPluginGraph([plugin]);
		expect(() =>
			validatePluginGraph(graph, new Set(["customers", "invoices"])),
		).not.toThrow();
		expect(graph.nodes[0]?.namespace).toBe("betterAuth");
	});

	it("infers the typed SDK namespace shape", () => {
		type Namespaces = PluginNamespacesFromPlugins<[typeof plugin]>;
		type Keys = keyof Namespaces["betterAuth"];
		const rpcKeys: Keys[] = ["getSession", "getCustomer", "requireCustomer"];
		expect(rpcKeys).toHaveLength(3);

		// @ts-expect-error server-scoped endpoint is excluded from the SDK
		const _server: Keys = "resolveSubject";
		// @ts-expect-error http-scoped endpoint is excluded from the SDK
		const _http: Keys = "subjectDeleted";
	});

	it("fails init fast without a usable auth instance", () => {
		const broken = betterAuth({ auth: partialFake<BetterAuthLike>({}) });
		expect(() => broken.init?.(partialFake<SenlyPluginContext>({}))).toThrow(
			"requires a Better Auth instance",
		);
	});
});

describe("betterAuth customer lifecycle", () => {
	it("reports auto-created and resolved customers to core lifecycle hooks", async () => {
		const calls: string[] = [];
		const auth = partialFake<BetterAuthLike>({
			api: {
				getSession: async () => ({
					user: {
						id: "auth_1",
						email: "ada@example.com",
						name: "Ada Lovelace",
						emailVerified: true,
					},
					session: { id: "session_1" },
				}),
			},
		});
		const customer = {
			id: "cus_1",
			email: "ada@example.com",
			first_name: "Ada",
		};
		const passthrough = createPaymentMiddleware(async () => ({}));
		const adapter = partialFake<DBAdapter>({
			findOne: async () => null,
			create: async ({ data }) =>
				// SAFETY: test stub returns the inserted link fields with a synthetic id.
				({ id: "link_1", ...data }) as never,
		});
		adapter.transaction = async (callback) => callback(adapter);
		const ctx = partialFake<SenlyPluginContext>({
			adapter,
			internalAdapter: {
				findCustomersByEmail: async () => [],
				createCustomer: async () => customer,
			},
			events: { emit: async () => ({}) },
			lifecycle: {
				customerCreated: async ({ customerId }) => {
					calls.push(`created:${customerId}`);
				},
				customerResolved: async ({ customerId, authSubjectId }) => {
					calls.push(`resolved:${customerId}:${authSubjectId}`);
				},
			},
			rateLimit: () => passthrough,
			logger: { warn: () => {} },
		});
		const plugin = betterAuth({ auth });
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing Better Auth endpoints");
		const endpoint = endpointTree.requireCustomer;

		const response = await endpoint({
			headers: new Headers(),
			context: { options: { version: "2026-11-26" } },
			asResponse: true,
		});
		if (!(response instanceof Response)) {
			throw new Error("expected a Response from requireCustomer");
		}

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ created: true });
		expect(calls).toEqual(["created:cus_1", "resolved:cus_1:auth_1"]);
	});
});

describe("deriveCustomerNames", () => {
	it("splits a full name into first and last", () => {
		expect(
			deriveCustomerNames({ email: "a@b.co", name: "Ada Lovelace" }),
		).toEqual({ first_name: "Ada", last_name: "Lovelace" });
	});

	it("keeps a single name as first name only", () => {
		expect(deriveCustomerNames({ email: "a@b.co", name: "Ada" })).toEqual({
			first_name: "Ada",
		});
	});

	it("joins multi-part last names", () => {
		expect(
			deriveCustomerNames({
				email: "a@b.co",
				name: "Ada King Lovelace",
			}),
		).toEqual({ first_name: "Ada", last_name: "King Lovelace" });
	});

	it("falls back to the email local part when name is missing", () => {
		expect(
			deriveCustomerNames({ email: "billing@acme.io", name: null }),
		).toEqual({ first_name: "billing" });
	});
});

describe("betterAuthErrors", () => {
	it("produces plugin-scoped typed errors", () => {
		const error = betterAuthErrors.noSession();
		expect(error.pluginId).toBe("better-auth");
		expect(error.code).toBe("BETTER_AUTH_NO_SESSION");
		expect(error.statusCode).toBe(401);

		expect(betterAuthErrors.webhookUnauthorized().statusCode).toBe(401);
		expect(betterAuthErrors.customerNotLinked().statusCode).toBe(404);
	});
});

describe("betterAuth webhook signature middleware", () => {
	const secret = "whsec_MfKQ9r8GKYqrTwjGPS0yHfhn7xj3mpTfRd2NGJmVqXc=";
	const body = JSON.stringify({ auth_subject_id: "auth_1" });
	const plugin = betterAuth({ auth: fakeAuth, webhookSecret: secret });
	const run = (request: Request, mount = plugin) => {
		// SAFETY: webhook signature middleware reads only `request` from the route context.
		return mount.middlewares?.[0]?.middleware({ request } as never);
	};

	const signed = async (timestamp: number, signingSecret = secret) => {
		const signature = await sign("msg_1", timestamp, body, signingSecret);
		return new Request(
			"http://localhost/better-auth/webhooks/subject-deleted",
			{
				method: "POST",
				body,
				headers: {
					"webhook-id": "msg_1",
					"webhook-timestamp": String(timestamp),
					"webhook-signature": signature,
				},
			},
		);
	};
	const now = () => Math.floor(Date.now() / 1000);

	it("accepts a fresh correctly signed request", async () => {
		await expect(run(await signed(now()))).resolves.toBeUndefined();
	});

	it("rejects the old static x-senly-auth-signature header", async () => {
		const request = new Request("http://localhost/x", {
			method: "POST",
			body,
			headers: { "x-senly-auth-signature": secret },
		});
		await expect(run(request)).rejects.toMatchObject({ statusCode: 401 });
	});

	it("rejects a timestamp older than five minutes", async () => {
		await expect(run(await signed(now() - 600))).rejects.toMatchObject({
			statusCode: 401,
		});
	});

	it("rejects a body changed after signing", async () => {
		const original = await signed(now());
		const tampered = new Request(original.url, {
			method: "POST",
			body: JSON.stringify({ auth_subject_id: "auth_2" }),
			headers: original.headers,
		});
		await expect(run(tampered)).rejects.toMatchObject({ statusCode: 401 });
	});

	it("rejects a signature made with another secret", async () => {
		const other = "whsec_QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU=";
		await expect(run(await signed(now(), other))).rejects.toMatchObject({
			statusCode: 401,
		});
	});

	it("rejects every request when no secret is configured", async () => {
		const open = betterAuth({ auth: fakeAuth });
		await expect(run(await signed(now()), open)).rejects.toMatchObject({
			statusCode: 401,
		});
	});
});

describe("betterAuth webhook through a better-call router", () => {
	const secret = "whsec_MfKQ9r8GKYqrTwjGPS0yHfhn7xj3mpTfRd2NGJmVqXc=";
	const body = JSON.stringify({ auth_subject_id: "auth_1" });

	const build = () => {
		const plugin = betterAuth({ auth: fakeAuth, webhookSecret: secret });
		const enqueued: unknown[] = [];
		const ctx = partialFake<SenlyPluginContext>({
			rateLimit: () => createPaymentMiddleware(async () => ({})),
			jobs: {
				enqueue: async (_name, payload) => {
					enqueued.push(payload);
					return null;
				},
			},
		});
		const endpoints = plugin.endpoints?.(ctx);
		const middleware = plugin.middlewares?.[0]?.middleware;
		if (!endpoints || !middleware) {
			throw new Error("missing Better Auth webhook endpoint or middleware");
		}
		const endpoint = endpoints.subjectDeleted;
		// SAFETY: DirectEndpoint is the erased direct-call signature for better-call endpoints.
		const callEndpoint = endpoint as DirectEndpoint;
		const wrappedHandler = async (input: DirectEndpointInput) => {
			// SAFETY: webhook signature middleware reads only `request` from the router context.
			await middleware(input as never);
			return callEndpoint(input);
		};
		const wrapped = Object.assign(wrappedHandler, endpoint);
		const router = createRouter(
			// SAFETY: wrapped preserves all endpoint metadata from `subjectDeleted` while running its middleware first.
			{ subjectDeleted: wrapped as typeof endpoint },
			{ routerContext: { options: { version: "2026-11-26" } } },
		);
		return { router, enqueued };
	};

	const request = async (timestamp: number) =>
		new Request("http://localhost/better-auth/webhooks/subject-deleted", {
			method: "POST",
			body,
			headers: {
				"content-type": "application/json",
				"webhook-id": "msg_1",
				"webhook-timestamp": String(timestamp),
				"webhook-signature": await sign("msg_1", timestamp, body, secret),
			},
		});

	it("accepts a correctly signed delivery and enqueues the cleanup", async () => {
		const { router, enqueued } = build();
		const response = await router.handler(
			await request(Math.floor(Date.now() / 1000)),
		);
		expect(response.status).toBe(200);
		expect(enqueued).toEqual([{ auth_subject_id: "auth_1" }]);
	});

	it("rejects a stale timestamp without enqueueing", async () => {
		const { router, enqueued } = build();
		const response = await router.handler(
			await request(Math.floor(Date.now() / 1000) - 600),
		);
		expect(response.status).toBeGreaterThanOrEqual(400);
		expect(enqueued).toEqual([]);
	});
});
