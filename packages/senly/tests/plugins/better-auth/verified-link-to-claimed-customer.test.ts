import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { SenlyPluginContext } from "@/core/plugins";
import { betterAuth } from "@/core/plugins/better-auth";
import type { BetterAuthLike } from "@/core/plugins/better-auth/types";
import { isSenlyPluginError } from "@/core/plugins/errors";
import type { DBAdapter } from "@/core/types/db/adapter";

type Customer = { id: string; email: string; first_name: string };
type LinkRow = {
	id: string;
	auth_provider: string;
	auth_subject_id: string;
	customer_id: string;
};
type Where = { field: string; value: unknown }[];

const email = "achieng@example.co.ke";

const sessionFor = (user: {
	id: string;
	email: string;
	name: string;
	emailVerified: boolean;
}): BetterAuthLike =>
	({
		api: {
			getSession: async () => ({
				user,
				session: { id: `session_${user.id}`, expiresAt: null },
			}),
		},
	}) as unknown as BetterAuthLike;

const matches = (link: LinkRow, where: Where) =>
	where.every(
		(clause) => link[clause.field as keyof LinkRow] === String(clause.value),
	);

const buildContext = () => {
	const links: LinkRow[] = [];
	const customers = new Map<string, Customer>();
	const adapter = {
		findOne: async ({ where }: { where: Where }) =>
			links.find((link) => matches(link, where)) ?? null,
		findMany: async ({ where }: { where: Where }) =>
			links.filter((link) => matches(link, where)),
		create: async ({ data }: { data: Omit<LinkRow, "id"> }) => {
			const row = { id: `link_${links.length + 1}`, ...data };
			links.push(row);
			return row;
		},
	} as unknown as DBAdapter;
	adapter.transaction = async (callback) => callback(adapter);
	const passthrough = createPaymentMiddleware(async () => ({}));
	const ctx = {
		adapter,
		internalAdapter: {
			findCustomerByEmail: async (value: string) =>
				[...customers.values()].find(
					(customer) => customer.email === value.toLowerCase(),
				) ?? null,
			findCustomerById: async (id: string) => customers.get(id) ?? null,
			createCustomer: async (input: { email: string; first_name: string }) => {
				const created = { id: `cus_${customers.size + 1}`, ...input };
				customers.set(created.id, created);
				return created;
			},
			updateCustomer: async (id: string, patch: Partial<Customer>) => {
				const next = { ...(customers.get(id) as Customer), ...patch };
				customers.set(id, next);
				return next;
			},
		},
		events: { emit: async () => ({}) },
		lifecycle: {
			customerCreated: async () => {},
			customerResolved: async () => {},
		},
		rateLimit: () => passthrough,
		logger: { warn: () => {}, debug: () => {} },
	} as unknown as SenlyPluginContext;
	return { ctx, links };
};

const resolve = async (auth: BetterAuthLike, ctx: SenlyPluginContext) => {
	const endpoints = betterAuth({ auth }).endpoints?.(ctx);
	if (!endpoints) throw new Error("missing Better Auth endpoints");
	const endpoint = endpoints.requireCustomer as unknown as (
		input: Record<string, unknown>,
	) => Promise<unknown>;
	try {
		const response = (await endpoint({
			headers: new Headers(),
			context: { options: { version: "2026-08-27" } },
			asResponse: true,
		})) as Response;
		// SAFETY: the endpoint answers `{ customer }` with a nullable customer.
		const body = (await response.json()) as { customer: Customer | null };
		return {
			code: null,
			status: response.status,
			customerId: body.customer?.id ?? null,
		};
	} catch (error) {
		const cause = error instanceof Error ? error.cause : error;
		if (!isSenlyPluginError(cause)) throw error;
		return { code: cause.code, status: cause.statusCode, customerId: null };
	}
};

describe("better-auth refuses a verified email match on a customer another subject holds", () => {
	it("a verified sign-up is not linked to the customer an earlier verified subject already holds", async () => {
		const { ctx, links } = buildContext();
		const first = sessionFor({
			id: "auth_first",
			email,
			name: "Mallory",
			emailVerified: true,
		});
		const owner = sessionFor({
			id: "auth_owner",
			email,
			name: "Achieng",
			emailVerified: true,
		});

		const created = await resolve(first, ctx);
		expect(created.customerId).not.toBeNull();

		const refused = await resolve(owner, ctx);
		expect(refused).toEqual({
			code: "BETTER_AUTH_CUSTOMER_ALREADY_LINKED",
			status: 403,
			customerId: null,
		});
		expect(links.map((link) => link.auth_subject_id)).toEqual(["auth_first"]);

		const again = await resolve(first, ctx);
		expect(again.customerId).toBe(created.customerId);
	});
});
