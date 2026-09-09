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

const fakeAuth = {
	api: {
		getSession: async () => null,
	},
} as unknown as BetterAuthLike;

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
		expect(typeof plugin.endpoints).toBe("function");
		expect(typeof plugin.jobs).toBe("function");
		expect(typeof plugin.init).toBe("function");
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
		// rpc endpoints appear; server/http-scoped endpoints must not.
		type Keys = keyof Namespaces["betterAuth"];
		const rpcKeys: Keys[] = ["getSession", "getCustomer", "requireCustomer"];
		expect(rpcKeys).toHaveLength(3);

		// @ts-expect-error server-scoped endpoint is excluded from the SDK
		const _server: Keys = "resolveSubject";
		// @ts-expect-error http-scoped endpoint is excluded from the SDK
		const _http: Keys = "subjectDeleted";
	});

	it("fails init fast without a usable auth instance", () => {
		const broken = betterAuth({ auth: {} as BetterAuthLike });
		expect(() => broken.init?.({} as never)).toThrow(
			"requires a Better Auth instance",
		);
	});
});

describe("betterAuth customer lifecycle", () => {
	it("reports auto-created and resolved customers to core lifecycle hooks", async () => {
		const calls: string[] = [];
		const auth = {
			api: {
				getSession: async () => ({
					user: {
						id: "auth_1",
						email: "ada@example.com",
						name: "Ada Lovelace",
					},
					session: { id: "session_1", expiresAt: null },
				}),
			},
		} as unknown as BetterAuthLike;
		const customer = {
			id: "cus_1",
			email: "ada@example.com",
			first_name: "Ada",
		};
		const passthrough = createPaymentMiddleware(async () => ({}));
		const adapter = {
			findOne: async () => null,
			create: async ({ data }: { data: Record<string, unknown> }) => ({
				id: "link_1",
				...data,
			}),
		} as unknown as DBAdapter;
		adapter.transaction = async (callback) => callback(adapter);
		const ctx = {
			adapter,
			internalAdapter: {
				findCustomerByEmail: async () => null,
				createCustomer: async () => customer,
			},
			events: { emit: async () => ({}) },
			lifecycle: {
				customerCreated: async ({ customerId }: { customerId: string }) => {
					calls.push(`created:${customerId}`);
				},
				customerResolved: async ({
					customerId,
					authSubjectId,
				}: {
					customerId: string;
					authSubjectId?: string;
				}) => {
					calls.push(`resolved:${customerId}:${authSubjectId}`);
				},
			},
			rateLimit: () => passthrough,
			logger: { warn: () => {} },
		} as unknown as SenlyPluginContext;
		const plugin = betterAuth({ auth });
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing Better Auth endpoints");
		const endpoint = endpointTree.requireCustomer;

		const response = (await endpoint({
			headers: new Headers(),
			context: { options: { version: "2026-08-27" } },
			asResponse: true,
		})) as Response;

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
