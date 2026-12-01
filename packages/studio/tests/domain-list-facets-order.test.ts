import { describe, expect, it } from "vitest";

import type { DomainContext } from "../src/lanes/domain";
import {
	decodeFacetQuery,
	decodePayoutListQuery,
	decodeSubscriptionListQuery,
	encodeSubscriptionListQuery,
} from "../src/lanes/domain/contract";
import {
	readFacetCounts,
	readPayouts,
	readSubscriptions,
} from "../src/lanes/domain/read";
import type {
	BenefitRow,
	DomainWhere,
	PayoutRow,
} from "../src/lanes/domain/read";
import { MPESA_REGISTRY } from "./support/payment-registry";

type BenefitFacetRow = Pick<BenefitRow, "id" | "type" | "deleted" | "active">;
type FakeRow = PayoutRow | BenefitFacetRow;
type Tables = { payouts?: PayoutRow[]; benefits?: BenefitFacetRow[] };

const holds = (row: FakeRow, clause: DomainWhere): boolean => {
	const value = Object.getOwnPropertyDescriptor(row, clause.field)?.value;
	switch (clause.operator ?? "eq") {
		case "eq":
			return value === clause.value;
		case "ne":
			return value !== clause.value;
		case "in":
			return Array.isArray(clause.value) && clause.value.includes(value);
		case "gt":
			return String(value) > String(clause.value);
		case "lt":
			return String(value) < String(clause.value);
		default:
			throw new Error(`the fake adapter cannot apply ${clause.operator}`);
	}
};

const uuid = (tail: number): string =>
	`00000000-0000-4000-8000-${String(tail).padStart(12, "0")}`;

const CUSTOMER_UUID = uuid(900);

const payout = (tail: number, status: PayoutRow["status"]): PayoutRow => ({
	id: uuid(tail),
	customer_id: CUSTOMER_UUID,
	provider: "DARAJA",
	amount: 150_000,
	currency: "KES",
	status,
	from_balance: false,
	recipient_identifier: "254712345678",
	receiver_party_public_name: null,
	originator_conversation_id: `orig-${tail}`,
	conversation_id: null,
	provider_reference: null,
	fee: null,
	provider_metadata: null,
	last_error: null,
	description: null,
	metadata: {},
	succeeded_at: null,
	failed_at: null,
	canceled_at: null,
	test_clock_id: null,
	created_at: new Date("2026-11-13T12:00:00.000Z"),
	updated_at: new Date("2026-11-13T12:05:00.000Z"),
});

const contextOver = (tables: Tables) => {
	const calls: Array<{ model: string; where: DomainWhere[] }> = [];
	const select = (model: string, where: DomainWhere[] = []): FakeRow[] => {
		const rows: FakeRow[] =
			model === "payouts"
				? (tables.payouts ?? [])
				: model === "benefits"
					? (tables.benefits ?? [])
					: [];
		return rows.filter((row) => where.every((clause) => holds(row, clause)));
	};
	const findMany = async (data: {
		model: string;
		where?: DomainWhere[];
		limit?: number;
		sortBy?: { field: string; direction: "asc" | "desc" };
	}) => {
		calls.push({ model: data.model, where: data.where ?? [] });
		const rows = select(data.model, data.where);
		rows.sort((a, b) => {
			const order = a.id.localeCompare(b.id);
			return data.sortBy?.direction === "asc" ? order : -order;
		});
		return rows.slice(0, data.limit);
	};
	const count = async (data: { model: string; where?: DomainWhere[] }) =>
		select(data.model, data.where).length;
	const findCustomersByIds: DomainContext["internalAdapter"]["findCustomersByIds"] =
		async () => [];
	const ctx: DomainContext = {
		paymentRegistry: MPESA_REGISTRY,
		// SAFETY: these list and facet reads call only findMany and count on the adapter.
		adapter: { findMany, count } as DomainContext["adapter"],
		// SAFETY: payout rows name their customers through findCustomersByIds alone.
		internalAdapter: {
			findCustomersByIds,
		} satisfies Partial<
			DomainContext["internalAdapter"]
		> as DomainContext["internalAdapter"],
	};
	return { ctx, calls };
};

const ids = (list: { data: Array<{ id: string }> }): string[] =>
	list.data.map((row) => row.id);

describe("multi-value list filters", () => {
	it("lists payouts in any of several statuses from a repeated URL key", async () => {
		const { ctx, calls } = contextOver({
			payouts: [
				payout(1, "PENDING"),
				payout(2, "FAILED"),
				payout(3, "SUCCEEDED"),
				payout(4, "FAILED"),
				payout(5, "PENDING"),
			],
		});
		const query = decodePayoutListQuery(
			new URLSearchParams("status=FAILED&status=SUCCEEDED"),
		);
		if (!query.success) throw query.error;

		const list = await readPayouts(ctx, query.data);

		expect(ids(list)).toEqual([4, 3, 2].map((tail) => `po_${uuid(tail)}`));
		expect(calls[0]?.where).toContainEqual({
			field: "status",
			value: ["FAILED", "SUCCEEDED"],
			operator: "in",
		});
	});

	it("still reads a single status from an old URL", () => {
		const query = decodeSubscriptionListQuery(
			new URLSearchParams("status=ACTIVE"),
		);
		expect(query.success && query.data.status).toEqual(["ACTIVE"]);
	});

	it("hands several subscription statuses and the order to the SDK list", async () => {
		type ListSubscriptions =
			DomainContext["internalAdapter"]["listSubscriptions"];
		const seen: Array<Parameters<ListSubscriptions>> = [];
		const listSubscriptions: ListSubscriptions = async (...args) => {
			seen.push(args);
			return { data: [], has_more: false };
		};
		const ctx: DomainContext = {
			paymentRegistry: MPESA_REGISTRY,
			// SAFETY: readSubscriptions with no rows never reaches the adapter.
			adapter: {} as DomainContext["adapter"],
			// SAFETY: readSubscriptions with no rows calls only listSubscriptions.
			internalAdapter: {
				listSubscriptions,
			} satisfies Partial<
				DomainContext["internalAdapter"]
			> as DomainContext["internalAdapter"],
		};
		const params = new URLSearchParams(
			encodeSubscriptionListQuery({
				status: ["ACTIVE", "PAST_DUE"],
				order: "asc",
			}),
		);
		expect(params.getAll("status")).toEqual(["ACTIVE", "PAST_DUE"]);
		const query = decodeSubscriptionListQuery(params);
		if (!query.success) throw query.error;

		await readSubscriptions(ctx, query.data);

		expect(seen).toEqual([
			[50, undefined, undefined, { status: ["ACTIVE", "PAST_DUE"] }, "asc"],
		]);
	});
});

describe("oldest-first lists", () => {
	it("pages payouts oldest first forward and back", async () => {
		const { ctx } = contextOver({
			payouts: [1, 2, 3, 4, 5].map((tail) => payout(tail, "PENDING")),
		});
		const id = (tail: number) => `po_${uuid(tail)}`;

		const first = await readPayouts(ctx, { limit: 2, order: "asc" });
		expect(ids(first)).toEqual([id(1), id(2)]);
		expect(first.hasMore).toBe(true);

		const second = await readPayouts(ctx, {
			limit: 2,
			order: "asc",
			startingAfter: id(2),
		});
		expect(ids(second)).toEqual([id(3), id(4)]);
		expect(second.hasMore).toBe(true);

		const last = await readPayouts(ctx, {
			limit: 2,
			order: "asc",
			startingAfter: id(4),
		});
		expect(ids(last)).toEqual([id(5)]);
		expect(last.hasMore).toBe(false);

		const back = await readPayouts(ctx, {
			limit: 2,
			order: "asc",
			endingBefore: id(5),
		});
		expect(ids(back)).toEqual([id(3), id(4)]);
		expect(back.hasMore).toBe(true);

		const head = await readPayouts(ctx, {
			limit: 2,
			order: "asc",
			endingBefore: id(3),
		});
		expect(ids(head)).toEqual([id(1), id(2)]);
		expect(head.hasMore).toBe(false);
	});
});

describe("facets.read", () => {
	it("counts benefit types among benefits that are not deleted", async () => {
		const { ctx } = contextOver({
			benefits: [
				{ id: "b1", type: "CREDITS", deleted: false, active: true },
				{ id: "b2", type: "CREDITS", deleted: true, active: true },
				{ id: "b3", type: "CUSTOM", deleted: false, active: false },
				{ id: "b4", type: "CREDITS", deleted: false, active: true },
			],
		});

		const types = await readFacetCounts(ctx, {
			resource: "benefits",
			field: "type",
		});
		const states = await readFacetCounts(ctx, {
			resource: "benefits",
			field: "state",
		});

		expect(types.counts).toMatchObject({ CREDITS: 2, CUSTOM: 1, LIMIT: 0 });
		expect(states.counts).toEqual({ active: 2, inactive: 1, deleted: 1 });
	});

	it("refuses a field the resource has no facet counts for", () => {
		const query = decodeFacetQuery(
			new URLSearchParams({ resource: "invoices", field: "number" }),
		);
		expect(query.success).toBe(false);
	});
});
