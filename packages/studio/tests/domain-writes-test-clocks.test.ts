import { describe, expect, it } from "vitest";

import {
	createDomainLane,
	domainRoutes,
	DOMAIN_LANE_BASE,
	matchDomainRoute,
} from "../src/lanes/domain";
import {
	TEST_CLOCK_ADVANCING_REASON,
	TEST_CLOCK_TIMELINE_LIMIT,
} from "../src/lanes/domain/contract";
import type { TestClockSummary } from "../src/lanes/domain/contract";
import type { DomainContext } from "../src/lanes/domain/read";
import {
	advanceTestClock,
	createTestClock,
	deleteTestClock,
} from "../src/lanes/domain/write";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain/write";
import { rejection } from "./support/rejection";

const CLOCK_UUID = "0199a0a0-0000-7000-8000-000000000070";
const CLOCK_ID = `clock_${CLOCK_UUID}`;
const CUSTOMER_UUID = "0199a0a0-0000-7000-8000-000000000071";
const INVOICE_UUID = "0199a0a0-0000-7000-8000-000000000072";
const EVENT_UUID = "0199a0a0-0000-7000-8000-000000000073";
const HELD_EMAIL_UUID = "0199a0a0-0000-7000-8000-000000000074";

const FROZEN = 1_767_225_600;
const TARGET = 1_769_904_000;

const CLOCK_ANSWER = {
	id: CLOCK_ID,
	object: "test_clock",
	name: "Renewals",
	frozen_time: FROZEN,
	status: "READY",
	advance_target: null,
	failure: null,
	outcome_queue: [],
	created_at: 1_790_000_000,
	updated_at: 1_790_000_000,
};
const CLOCK_SUMMARY: TestClockSummary = {
	id: CLOCK_ID,
	name: "Renewals",
	frozenTime: "2026-01-01T00:00:00.000Z",
	status: "READY",
	advanceTarget: null,
	failure: null,
	createdAt: new Date(1_790_000_000 * 1000).toISOString(),
};

const refusal = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

type Op = "list" | "retrieve" | "create" | "advance" | "delete";

const clockApi = (
	answers: Partial<Record<Op, DomainWriteCallable>>,
	options: { testClocks?: boolean } = {},
) => {
	const calls: Array<{ op: Op; context: Parameters<DomainWriteCallable>[0] }> =
		[];
	const record =
		(op: Op): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			const answer = answers[op];
			if (answer === undefined) throw new Error(`${op} was not expected`);
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: {
			create: refuse,
			update: refuse,
			delete: refuse,
			benefits: { attach: refuse, detach: refuse },
		},
		prices: {
			create: refuse,
			update: refuse,
			archive: refuse,
			tiers: { create: refuse },
		},
		discounts: { create: refuse, update: refuse, delete: refuse },
		invoices: {
			create: refuse,
			update: refuse,
			finalize: refuse,
			void: refuse,
			markUncollectible: refuse,
		},
		invoiceItems: {
			create: refuse,
			retrieve: refuse,
			update: refuse,
			delete: refuse,
		},
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: { sessions: { create: refuse, expire: refuse } },
		meters: { create: refuse, update: refuse, usage: refuse },
		meterEvents: { create: refuse },
		paymentMethods: {
			create: refuse,
			update: refuse,
			attach: refuse,
			detach: refuse,
			delete: refuse,
		},
		benefits: { create: refuse, update: refuse, delete: refuse },
		...(options.testClocks === false
			? {}
			: {
					testClocks: {
						list: record("list"),
						retrieve: record("retrieve"),
						create: record("create"),
						advance: record("advance"),
						delete: record("delete"),
					},
				}),
	};
	return { api, calls };
};

describe("test clock writes", () => {
	it("creates a clock with its start time in unix seconds", async () => {
		const { api, calls } = clockApi({ create: async () => CLOCK_ANSWER });
		expect(
			await createTestClock(api, {
				name: "  Renewals ",
				frozenTime: "2026-01-01T00:00:00.000Z",
			}),
		).toEqual(CLOCK_SUMMARY);
		expect(calls).toEqual([
			{
				op: "create",
				context: { body: { name: "Renewals", frozen_time: FROZEN } },
			},
		]);
	});

	it("refuses a nameless clock before reaching the api", async () => {
		const { api, calls } = clockApi({});
		const error = await rejection(() =>
			createTestClock(api, { name: " ", frozenTime: "2026-01-01T00:00:00Z" }),
		);
		expect(error.code).toBe("invalid_input");
		expect(error.message).toMatch(/^name:/);
		expect(calls).toEqual([]);
	});

	it("advances to the target in unix seconds and answers the clock as advancing", async () => {
		const { api, calls } = clockApi({
			advance: async () => ({
				...CLOCK_ANSWER,
				status: "ADVANCING",
				advance_target: TARGET,
			}),
		});
		expect(
			await advanceTestClock(api, CLOCK_ID, {
				to: "2026-02-01T00:00:00.000Z",
			}),
		).toEqual({
			...CLOCK_SUMMARY,
			status: "ADVANCING",
			advanceTarget: "2026-02-01T00:00:00.000Z",
		});
		expect(calls).toEqual([
			{
				op: "advance",
				context: { params: { id: CLOCK_ID }, body: { to: TARGET } },
			},
		]);
	});

	it("keeps the api's sentence on each advance refusal and codes the ones the page acts on", async () => {
		const cases: Array<[Error, string, number]> = [
			[
				refusal(
					409,
					"TEST_CLOCK_ADVANCING",
					"This test clock is already advancing. Wait for `test_clock.ready`, then advance again.",
				),
				"test_clock_advancing",
				409,
			],
			[
				refusal(
					400,
					"TEST_CLOCK_TIME_BACKWARDS",
					"Test clocks only move forward. Choose a time after the clock's current time.",
				),
				"invalid_input",
				400,
			],
			[
				refusal(
					400,
					"TEST_CLOCK_ADVANCE_TOO_FAR",
					"This advance covers more than two billing periods. Advance to the latest allowed time, then advance again.",
				),
				"invalid_input",
				400,
			],
			[
				refusal(404, "TEST_CLOCK_NOT_FOUND", "No test clock with this id."),
				"unknown_test_clock",
				404,
			],
			[
				refusal(
					404,
					"TEST_CLOCKS_DISABLED",
					"Test clocks are turned off. Set `testClocks: true` in `createSenly` to use them.",
				),
				"test_clocks_disabled",
				404,
			],
		];
		for (const [cause, code, status] of cases) {
			const { api } = clockApi({
				advance: async () => {
					throw cause;
				},
			});
			const error = await rejection(() =>
				advanceTestClock(api, CLOCK_ID, { to: "2026-02-01T00:00:00Z" }),
			);
			expect([error.code, error.message]).toEqual([code, cause.message]);

			const lane = createDomainLane({
				ctxPromise: new Promise<DomainContext>(() => {}),
				api,
			});
			const url = new URL(
				`http://studio${DOMAIN_LANE_BASE}/test-clocks/${CLOCK_ID}/advance`,
			);
			const match = matchDomainRoute(domainRoutes(lane), url, "POST");
			if (!match.ok) throw new Error("the advance route did not match");
			expect(
				await match.route.handle(url, { to: "2026-02-01T00:00:00Z" }),
			).toEqual({ status, body: { code, message: cause.message } });
		}
	});

	it("names the latest allowed time when an advance goes too far", async () => {
		const message =
			"This advance covers more than two billing periods. Advance to the latest allowed time, then advance again.";
		const { api } = clockApi({
			advance: async () => {
				throw Object.assign(new Error(message), {
					name: "ENDPOINT_ERROR",
					cause: Object.assign(new Error(message), {
						statusCode: 400,
						errorCode: "TEST_CLOCK_ADVANCE_TOO_FAR",
						context: { latest_allowed_to: TARGET },
					}),
				});
			},
		});
		const error = await rejection(() =>
			advanceTestClock(api, CLOCK_ID, { to: "2034-01-01T00:00:00Z" }),
		);
		expect([error.code, error.message]).toEqual([
			"invalid_input",
			`${message} The latest allowed time is 2026-02-01T00:00:00.000Z.`,
		]);
	});

	it("deletes a clock, and calls a missing one an unknown test clock", async () => {
		const gone = clockApi({
			delete: async () => ({
				id: CLOCK_ID,
				object: "test_clock",
				deleted: true,
			}),
		});
		expect(await deleteTestClock(gone.api, CLOCK_ID)).toEqual({
			id: CLOCK_ID,
			deleted: true,
		});
		expect(gone.calls[0]?.context).toEqual({ params: { id: CLOCK_ID } });

		const missing = clockApi({
			delete: async () => {
				throw refusal(
					404,
					"TEST_CLOCK_NOT_FOUND",
					"No test clock with this id.",
				);
			},
		});
		expect(
			(await rejection(() => deleteTestClock(missing.api, CLOCK_ID))).code,
		).toBe("unknown_test_clock");
	});

	it("refuses to delete an advancing clock with the shared advancing reason", async () => {
		const { api } = clockApi({
			delete: async () => {
				throw refusal(
					409,
					"TEST_CLOCK_ADVANCING",
					"This test clock is already advancing. Wait for `test_clock.ready`, then advance again.",
				);
			},
		});
		const error = await rejection(() => deleteTestClock(api, CLOCK_ID));
		expect([error.code, error.message]).toEqual([
			"test_clock_advancing",
			`${TEST_CLOCK_ADVANCING_REASON}. Wait for the advance to finish, then delete the clock.`,
		]);
	});

	it("reports test clocks off when the app's core has none", async () => {
		const { api } = clockApi({}, { testClocks: false });
		const error = await rejection(() =>
			createTestClock(api, {
				name: "Renewals",
				frozenTime: "2026-01-01T00:00:00Z",
			}),
		);
		expect(error.code).toBe("test_clocks_disabled");
	});
});

describe("test clock reads through the lane", () => {
	const counted: unknown[] = [];
	const findMany: Array<{
		model: string;
		where: unknown;
		limit: number | undefined;
	}> = [];
	const ctx: DomainContext = {
		adapter: {
			count: async (query: { model: string; where: unknown }) => {
				counted.push(query.where);
				return 2;
			},
			findMany: async (query: {
				model: string;
				where: unknown;
				limit?: number;
			}) => {
				findMany.push({
					model: query.model,
					where: query.where,
					limit: query.limit,
				});
				switch (query.model) {
					case "customers":
						return [
							{
								id: CUSTOMER_UUID,
								email: "ada@example.com",
								phone_number: "254708000001",
								first_name: "Ada",
								last_name: null,
								external_id: null,
								created_at: new Date("2026-09-01T00:00:00Z"),
							},
						];
					case "invoices":
						return [{ id: INVOICE_UUID }];
					case "email_deliveries":
						return [
							{
								id: HELD_EMAIL_UUID,
								type: "subscription.trial_ending",
								recipient: "ada@example.com",
								data: { subscription_id: "sub_1" },
								clock_time: new Date("2026-09-03T09:00:00Z"),
								created_at: new Date("2026-09-10T00:00:00Z"),
							},
						];
					case "events":
						return [
							{
								id: EVENT_UUID,
								type: "invoice.paid",
								object_type: "invoice",
								object_id: INVOICE_UUID,
								delivery_count: 0,
								last_delivery_status: null,
								successful_deliveries: 0,
								failed_deliveries: 0,
								created_at: new Date("2026-09-02T00:00:00Z"),
							},
						];
					default:
						return [];
				}
			},
		},
	} as never;

	it("lists clocks with each one's live customer count", async () => {
		const { api, calls } = clockApi({
			list: async () => ({
				object: "list",
				data: [CLOCK_ANSWER],
				has_more: true,
			}),
		});
		const lane = createDomainLane({ ctxPromise: Promise.resolve(ctx), api });
		expect(await lane.listTestClocks({ limit: 1 })).toEqual({
			data: [
				{
					...CLOCK_SUMMARY,
					customerCount: 2,
					subscriptionCount: 0,
					nextEvent: null,
				},
			],
			hasMore: true,
		});
		expect(calls[0]?.context).toEqual({ query: { limit: 1 } });
		expect(counted).toEqual([
			[
				{ field: "test_clock_id", value: CLOCK_UUID },
				{ field: "deleted", value: false },
			],
		]);
	});

	it("answers the clock's customers and the events on the records it owns", async () => {
		const { api } = clockApi({ retrieve: async () => CLOCK_ANSWER });
		const lane = createDomainLane({ ctxPromise: Promise.resolve(ctx), api });
		const detail = await lane.getTestClock(CLOCK_ID);
		expect(detail.clock).toEqual(CLOCK_SUMMARY);
		expect(detail.customers.map((customer) => customer.id)).toEqual([
			`cus_${CUSTOMER_UUID}`,
		]);
		expect(detail.heldEmails).toEqual([
			{
				id: `emd_${HELD_EMAIL_UUID}`,
				type: "subscription.trial_ending",
				recipient: "ada@example.com",
				data: { subscription_id: "sub_1" },
				clockTime: "2026-09-03T09:00:00.000Z",
			},
		]);
		expect(
			findMany.find((call) => call.model === "email_deliveries")?.where,
		).toEqual([
			{ field: "test_clock_id", value: CLOCK_UUID },
			{ field: "status", value: "held" },
		]);
		expect(detail.timeline).toEqual([
			{
				id: `evt_${EVENT_UUID}`,
				type: "invoice.paid",
				objectType: "invoice",
				objectId: INVOICE_UUID,
				deliveryCount: 0,
				lastDeliveryStatus: null,
				successfulDeliveries: 0,
				failedDeliveries: 0,
				createdAt: "2026-09-02T00:00:00.000Z",
			},
		]);
		const events = findMany.find((call) => call.model === "events");
		expect(events?.where).toEqual([
			{
				field: "object_id",
				value: [
					CLOCK_UUID,
					CLOCK_ID,
					CUSTOMER_UUID,
					`cus_${CUSTOMER_UUID}`,
					INVOICE_UUID,
					`in_${INVOICE_UUID}`,
				],
				operator: "in",
			},
		]);
		expect(events?.limit).toBe(TEST_CLOCK_TIMELINE_LIMIT);
	});

	it("shows a clocked customer's clock on the customer detail", async () => {
		const { api, calls } = clockApi({ retrieve: async () => CLOCK_ANSWER });
		const customerCtx: DomainContext = {
			adapter: {
				findMany: async () => [],
				sumBy: async () => [],
				count: async () => 0,
				countBy: async () => [],
			},
			internalAdapter: {
				findCustomerById: async () => ({
					id: `cus_${CUSTOMER_UUID}`,
					email: null,
					phone_number: null,
					first_name: "Ada",
					last_name: null,
					external_id: null,
					test_clock_id: CLOCK_ID,
					created_at: 1_790_000_000,
				}),
				listSubscriptions: async () => ({ data: [], has_more: false }),
				listPaymentIntents: async () => ({ data: [], has_more: false }),
				listInvoices: async () => ({ data: [], has_more: false }),
				listTransactions: async () => ({ data: [], has_more: false }),
				listEvents: async () => ({ data: [], has_more: false }),
			},
		} as never;
		const lane = createDomainLane({
			ctxPromise: Promise.resolve(customerCtx),
			api,
		});
		const detail = await lane.getCustomer(`cus_${CUSTOMER_UUID}`);
		expect(detail.testClock).toEqual({
			id: CLOCK_ID,
			name: "Renewals",
			frozenTime: "2026-01-01T00:00:00.000Z",
		});
		expect(calls[0]?.context).toEqual({ params: { id: CLOCK_ID } });
	});
});

describe("test clock advance history and schedule", () => {
	const ADVANCING_UUID = "0199a0a0-0000-7000-8000-000000000081";
	const READY_UUID = "0199a0a0-0000-7000-8000-000000000082";
	const SUB_UUID = "0199a0a0-0000-7000-8000-000000000083";
	const clockData = (frozen: number, target: number | null) => ({
		id: CLOCK_ID,
		frozen_time: frozen,
		advance_target: target,
	});
	const ctx: DomainContext = {
		adapter: {
			sumBy: async () => [],
			findMany: async (query: {
				model: string;
				where: Array<{ field: string; value: unknown }>;
			}) => {
				if (query.model === "subscriptions") {
					return [
						{
							id: SUB_UUID,
							customer_id: CUSTOMER_UUID,
							status: "ACTIVE",
							current_period_end: new Date((FROZEN + 86_400) * 1000),
							trial_end: null,
						},
						{
							id: "ended",
							customer_id: CUSTOMER_UUID,
							status: "CANCELED",
							current_period_end: new Date((FROZEN + 172_800) * 1000),
							trial_end: null,
						},
					];
				}
				if (query.model !== "events") return [];
				const types = query.where.find((clause) => clause.field === "type");
				if (types !== undefined) {
					return [
						{
							id: READY_UUID,
							type: "test_clock.ready",
							data: clockData(TARGET, null),
							created_at: new Date("2026-09-02T00:00:05Z"),
						},
						{
							id: ADVANCING_UUID,
							type: "test_clock.advancing",
							data: clockData(FROZEN, TARGET),
							created_at: new Date("2026-09-02T00:00:00Z"),
						},
					];
				}
				return [
					{
						id: EVENT_UUID,
						type: "invoice.paid",
						object_type: "invoice",
						object_id: INVOICE_UUID,
						delivery_count: 0,
						last_delivery_status: null,
						successful_deliveries: 0,
						failed_deliveries: 0,
						created_at: new Date("2026-09-02T00:00:03Z"),
					},
				];
			},
		},
	} as never;

	it("pairs each advancing event with the event that settled it and counts what it caused", async () => {
		const { api } = clockApi({ retrieve: async () => CLOCK_ANSWER });
		const lane = createDomainLane({ ctxPromise: Promise.resolve(ctx), api });
		const detail = await lane.getTestClock(CLOCK_ID);
		expect(detail.advances).toEqual([
			{
				id: `evt_${ADVANCING_UUID}`,
				startedAt: "2026-09-02T00:00:00.000Z",
				from: new Date(FROZEN * 1000).toISOString(),
				to: new Date(TARGET * 1000).toISOString(),
				outcome: "ready",
				finishedAt: "2026-09-02T00:00:05.000Z",
				reachedTime: new Date(TARGET * 1000).toISOString(),
				caused: [{ type: "invoice.paid", count: 1 }],
			},
		]);
	});

	it("lists live subscriptions and what is due after the clock's time", async () => {
		const { api } = clockApi({ retrieve: async () => CLOCK_ANSWER });
		const lane = createDomainLane({ ctxPromise: Promise.resolve(ctx), api });
		const detail = await lane.getTestClock(CLOCK_ID);
		expect(detail.subscriptions.map((row) => row.id)).toEqual([
			`sub_${SUB_UUID}`,
			"sub_ended",
		]);
		expect(detail.upcoming).toEqual([
			{
				kind: "renewal",
				at: new Date((FROZEN + 86_400) * 1000).toISOString(),
				subscriptionId: `sub_${SUB_UUID}`,
				customerId: `cus_${CUSTOMER_UUID}`,
			},
		]);
	});
});
