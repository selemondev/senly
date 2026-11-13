import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { SenlyPluginContext } from "@/core/plugins";
import { betterAuth } from "@/core/plugins/better-auth";
import type { BetterAuthLike } from "@/core/plugins/better-auth/types";
import { isSenlyPluginError } from "@/core/plugins/errors";
import type { DBAdapter } from "@/core/types/db/adapter";

type Customer = {
	id: string;
	email: string;
	first_name: string;
	metadata?: Record<string, unknown>;
};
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

const buildContext = (seed: Customer[] = [], seedLinks: LinkRow[] = []) => {
	const links: LinkRow[] = [...seedLinks];
	const customers = new Map<string, Customer>(
		seed.map((customer) => [customer.id, customer]),
	);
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
			findCustomersByEmail: async (value: string) =>
				[...customers.values()].filter(
					(customer) => customer.email === value.toLowerCase(),
				),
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
	return { ctx, links, customers };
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

const verified = (id: string, name: string) =>
	sessionFor({ id, email, name, emailVerified: true });

const linkTo = (subject: string, customerId: string): LinkRow => ({
	id: `link_${subject}`,
	auth_provider: "better-auth",
	auth_subject_id: subject,
	customer_id: customerId,
});

describe("better-auth links a verified subject to a customer by email only when one unlinked customer has it", () => {
	it("links the subject to the only unlinked customer with that email", async () => {
		const guest = { id: "cus_guest", email, first_name: "Achieng" };
		const { ctx, links, customers } = buildContext([guest]);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).toBe("cus_guest");
		expect(links.map((link) => link.customer_id)).toEqual(["cus_guest"]);
		expect([...customers.keys()]).toEqual(["cus_guest"]);
	});

	it("links the subject to the only unlinked customer that the server created with that email", async () => {
		const imported = {
			id: "cus_imported",
			email,
			first_name: "Achieng",
			metadata: { created_by: "migration" },
		};
		const { ctx, links, customers } = buildContext([imported]);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).toBe("cus_imported");
		expect(links.map((link) => link.customer_id)).toEqual(["cus_imported"]);
		expect([...customers.keys()]).toEqual(["cus_imported"]);
	});

	it("creates a new customer instead of linking a guest that checkout created with that email", async () => {
		const guest = {
			id: "cus_guest",
			email,
			first_name: "Mallory",
			metadata: { created_by: "checkout" },
		};
		const { ctx, links, customers } = buildContext([guest]);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).not.toBeNull();
		expect(resolved.customerId).not.toBe("cus_guest");
		expect(links.map((link) => link.customer_id)).toEqual([
			resolved.customerId,
		]);
		expect(customers.size).toBe(2);
	});

	it("links the only unlinked customer that is not a checkout guest when a guest has the same email", async () => {
		const guest = {
			id: "cus_guest",
			email,
			first_name: "Mallory",
			metadata: { created_by: "checkout" },
		};
		const open = { id: "cus_open", email, first_name: "Achieng" };
		const { ctx, links } = buildContext([guest, open]);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).toBe("cus_open");
		expect(links.map((link) => link.customer_id)).toEqual(["cus_open"]);
	});

	it("creates a new customer when the only customer with that email belongs to another subject", async () => {
		const held = { id: "cus_held", email, first_name: "Mallory" };
		const { ctx, links, customers } = buildContext(
			[held],
			[linkTo("auth_first", "cus_held")],
		);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).not.toBeNull();
		expect(resolved.customerId).not.toBe("cus_held");
		expect(links.map((link) => link.auth_subject_id)).toEqual([
			"auth_first",
			"auth_owner",
		]);
		expect(customers.size).toBe(2);
	});

	it("creates a new customer instead of choosing between several unlinked customers with that email", async () => {
		const first = { id: "cus_first", email, first_name: "First" };
		const second = { id: "cus_second", email, first_name: "Second" };
		const { ctx, links, customers } = buildContext([first, second]);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).not.toBeNull();
		expect(["cus_first", "cus_second"]).not.toContain(resolved.customerId);
		expect(links.map((link) => link.customer_id)).toEqual([
			resolved.customerId,
		]);
		expect(customers.size).toBe(3);
	});

	it("links the single unlinked customer even when other customers with that email are already linked", async () => {
		const held = { id: "cus_held", email, first_name: "Mallory" };
		const open = { id: "cus_open", email, first_name: "Achieng" };
		const { ctx, links } = buildContext(
			[held, open],
			[linkTo("auth_first", "cus_held")],
		);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).toBe("cus_open");
		expect(links.map((link) => link.customer_id)).toEqual([
			"cus_held",
			"cus_open",
		]);
	});

	it("resolves a returning subject to the customer it was linked to", async () => {
		const { ctx } = buildContext();
		const first = verified("auth_first", "Achieng");

		const created = await resolve(first, ctx);
		const again = await resolve(first, ctx);

		expect(created.customerId).not.toBeNull();
		expect(again.customerId).toBe(created.customerId);
	});
});
