import { createSenly } from "@senly/core";
import { definePaymentProvider } from "@senly/provider";
import { createProviderSandbox } from "@senly/provider/testing";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import type {
	PaymentMethodDeleted,
	PaymentMethodDetail,
} from "../src/lanes/domain/contract";
import {
	DETACH_BEFORE_DELETE,
	PAYMENT_METHOD_REFUSALS,
	StudioDomainError,
} from "../src/lanes/domain/errors";
import {
	readPaymentMethodDetail,
	readPaymentMethods,
} from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";
import {
	ATTACH_BEFORE_DEFAULT,
	attachPaymentMethod,
	createPaymentMethod as savePaymentMethod,
	deletePaymentMethod,
	detachPaymentMethod,
	makeDefaultPaymentMethod,
	updatePaymentMethod,
} from "../src/lanes/domain/write";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
	PaymentMethodDetailOf,
} from "../src/lanes/domain/write";
import { rejection } from "./support/rejection";

const createPaymentMethod = savePaymentMethod.bind(null, async () => [
	{ provider: "north", slug: "mpesa" },
]);

const PM_ID = "pm_0199a0a0-0000-7000-8000-000000000040";
const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000041";

const refusal = (sdkCode: string): string => {
	const sentence = PAYMENT_METHOD_REFUSALS[sdkCode];
	if (sentence === undefined) throw new Error(`no sentence for ${sdkCode}`);
	return sentence;
};
const IN_USE = refusal("PAYMENT_METHOD_IN_USE");
const ALREADY_EXISTS = refusal("PAYMENT_METHOD_ALREADY_EXISTS");
const ALREADY_ATTACHED = refusal("PAYMENT_METHOD_ALREADY_ATTACHED");
const ALREADY_DETACHED = refusal("PAYMENT_METHOD_ALREADY_DETACHED");
const NO_CUSTOMER = refusal("CUSTOMER_NOT_FOUND");

const detail: PaymentMethodDetail = {
	paymentMethod: {
		id: PM_ID,
		state: "default",
		provider: "DARAJA",
		payerType: "phone",
		network: null,
		phoneNumber: "+254712345678",
		customerId: CUSTOMER_ID,
		customerName: "Ada Lovelace",
		lastUsedAt: null,
		createdAt: "2026-09-14T12:00:00.000Z",
		metadata: {},
		deletedAt: null,
		updatedAt: "2026-09-14T12:00:00.000Z",
	},
	subscriptions: [],
	invoices: [],
	events: [],
};

const apiError = (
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

type Step =
	| "customers.update"
	| "paymentMethods.create"
	| "paymentMethods.update"
	| "paymentMethods.attach"
	| "paymentMethods.detach"
	| "paymentMethods.delete"
	| "detail";

const paymentMethodApi = (
	answer: DomainWriteCallable,
	read: PaymentMethodDetailOf = async () => detail,
) => {
	const calls: Array<{
		op: Step;
		context?: Parameters<DomainWriteCallable>[0];
	}> = [];
	const record =
		(op: Exclude<Step, "detail">): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: {
			create: refuse,
			update: record("customers.update"),
			delete: refuse,
		},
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
			create: record("paymentMethods.create"),
			update: record("paymentMethods.update"),
			attach: record("paymentMethods.attach"),
			detach: record("paymentMethods.detach"),
			delete: record("paymentMethods.delete"),
		},
		benefits: { create: refuse, update: refuse, delete: refuse },
	};
	const detailOf: PaymentMethodDetailOf = async (paymentMethodId) => {
		calls.push({ op: "detail", context: { params: { id: paymentMethodId } } });
		return read(paymentMethodId);
	};
	return { api, detailOf, calls };
};

const unreadable: PaymentMethodDetailOf = async () => {
	throw new Error("the detail read failed");
};

describe("payment method writes without an instance", () => {
	it("creates through the callable, then answers the created method's detail", async () => {
		const { api, detailOf, calls } = paymentMethodApi(async () => ({
			id: PM_ID,
			object: "payment_method",
		}));

		const created = await createPaymentMethod(
			api,
			{ customer_id: CUSTOMER_ID, phone_number: "+254712345678" },
			detailOf,
		);

		expect(created).toEqual(detail);
		expect(calls.map((call) => call.op)).toEqual([
			"paymentMethods.create",
			"detail",
		]);
		expect(calls[0]?.context?.body).toMatchObject({
			customer_id: CUSTOMER_ID,
			phone_number: "+254712345678",
		});
		expect(calls[1]?.context).toEqual({ params: { id: PM_ID } });
	});

	it("keeps the selected network when adding a Kenyan mobile number", async () => {
		const { api, detailOf, calls } = paymentMethodApi(async () => ({
			id: PM_ID,
			object: "payment_method",
		}));
		await createPaymentMethod(
			api,
			{
				customer_id: CUSTOMER_ID,
				type: "mobile_money",
				network: "mpesa",
				phone_number: "+254712345678",
			},
			detailOf,
		);
		expect(calls[0]?.context?.body).toMatchObject({
			phone_number: "+254712345678",
			metadata: { type: "mobile_money", network: "mpesa" },
		});
	});

	it("saves a phone with a single matching registered prompt and refuses ambiguous routes", async () => {
		const { api, detailOf, calls } = paymentMethodApi(async () => ({
			id: PM_ID,
			object: "payment_method",
		}));
		const input = {
			customer_id: CUSTOMER_ID,
			phone_number: "+14155552671",
			type: "mobile_money",
			network: "debit",
		};
		const main = { provider: "north-1", slug: "debit" };
		const second = { provider: "north-2", slug: "debit" };
		const error = await rejection(() =>
			savePaymentMethod(async () => [main, second], api, input, detailOf),
		);
		expect(error.code).toBe("invalid_input");
		expect(calls).toEqual([]);
		await savePaymentMethod(async () => [main], api, input, detailOf);
		expect(calls[0]?.context?.body).toMatchObject({
			provider: "north-1",
			phone_number: "+14155552671",
			metadata: { network: "debit" },
		});
	});

	it("checks the provider and network together before saving a phone number", async () => {
		const { api, detailOf, calls } = paymentMethodApi(async () => ({
			id: PM_ID,
			object: "payment_method",
		}));
		const input = {
			customer_id: CUSTOMER_ID,
			phone_number: "+254712345678",
			type: "mobile_money",
			network: "mpesa",
			provider: "shop",
		};
		const networks = [{ provider: "shop", slug: "mpesa" }];
		for (const invalid of [
			{ ...input, provider: "other" },
			{ ...input, network: "card" },
		]) {
			const error = await rejection(() =>
				savePaymentMethod(async () => networks, api, invalid, detailOf),
			);
			expect(error.code).toBe("invalid_input");
		}
		expect(calls).toEqual([]);
		await savePaymentMethod(async () => networks, api, input, detailOf);
		expect(calls[0]?.context?.body).toMatchObject({
			provider: "shop",
			metadata: { network: "mpesa" },
		});
	});

	it("keeps the selected network out of editable metadata", async () => {
		const { api, detailOf, calls } = paymentMethodApi(
			async () => ({ id: PM_ID, object: "payment_method" }),
			async () => ({
				...detail,
				paymentMethod: {
					...detail.paymentMethod,
					network: "mpesa",
					metadata: { network: "mpesa" },
				},
			}),
		);
		const metadata = { network: "card" };
		for (const write of [
			() =>
				createPaymentMethod(
					api,
					{ customer_id: CUSTOMER_ID, phone_number: "+254712345678", metadata },
					detailOf,
				),
			() => updatePaymentMethod(api, PM_ID, { metadata }, detailOf),
		])
			expect((await rejection(write)).code).toBe("invalid_input");
		expect(calls).toEqual([]);
		await updatePaymentMethod(
			api,
			PM_ID,
			{ metadata: { label: "Personal" } },
			detailOf,
		);
		expect(
			calls.find((call) => call.op === "paymentMethods.update")?.context?.body,
		).toMatchObject({ metadata: { label: "Personal", network: "mpesa" } });
	});

	it("rejects invalid mobile money numbers before calling the SDK", async () => {
		const { api, detailOf, calls } = paymentMethodApi(refuse);
		for (const phone_number of [
			"+0123456789",
			"+7",
			"+2542123456781234",
			undefined,
		]) {
			const input = {
				customer_id: CUSTOMER_ID,
				type: "mobile_money",
				network: "mpesa",
				phone_number,
			};
			const error = await rejection(() =>
				createPaymentMethod(api, input, detailOf),
			);
			expect(error.code).toBe("invalid_input");
		}
		expect(calls).toEqual([]);
	});

	it("sends the id as a path parameter, with the body only where the route takes one", async () => {
		const { api, detailOf, calls } = paymentMethodApi(async () => ({
			id: PM_ID,
			object: "payment_method",
			deleted: true,
		}));

		await updatePaymentMethod(
			api,
			PM_ID,
			{ metadata: { label: "Work" } },
			detailOf,
		);
		await attachPaymentMethod(
			api,
			PM_ID,
			{ customer_id: CUSTOMER_ID },
			detailOf,
		);
		await detachPaymentMethod(api, PM_ID, detailOf);
		expect(await deletePaymentMethod(api, PM_ID)).toEqual({
			id: PM_ID,
			deleted: true,
		});

		expect(
			calls
				.filter((call) => call.op !== "detail")
				.map((call) => [call.op, call.context]),
		).toEqual([
			[
				"paymentMethods.update",
				{ params: { id: PM_ID }, body: { metadata: { label: "Work" } } },
			],
			[
				"paymentMethods.attach",
				{ params: { id: PM_ID }, body: { customer_id: CUSTOMER_ID } },
			],
			["paymentMethods.detach", { params: { id: PM_ID } }],
			["paymentMethods.delete", { params: { id: PM_ID } }],
		]);
		expect(calls.filter((call) => call.op === "detail")).toHaveLength(4);
	});

	it("refuses a malformed id or payload before any callable", async () => {
		const { api, detailOf, calls } = paymentMethodApi(refuse);

		for (const write of [
			() => updatePaymentMethod(api, "pm_zzz", { metadata: {} }, detailOf),
			() =>
				attachPaymentMethod(
					api,
					CUSTOMER_ID,
					{ customer_id: CUSTOMER_ID },
					detailOf,
				),
			() => detachPaymentMethod(api, "pm_zzz", detailOf),
			() => deletePaymentMethod(api, "nope"),
		]) {
			expect((await rejection(write)).code).toBe("unknown_payment_method");
		}

		for (const write of [
			() =>
				createPaymentMethod(
					api,
					{ customer_id: CUSTOMER_ID, phone_number: "0712345678" },
					detailOf,
				),
			() =>
				createPaymentMethod(api, { phone_number: "+254712345678" }, detailOf),
			() =>
				createPaymentMethod(
					api,
					{
						customer_id: CUSTOMER_ID,
						type: "stablecoin",
						network: "wallet",
						payer_identifier: "+254712345678",
					},
					detailOf,
				),
			() => attachPaymentMethod(api, PM_ID, {}, detailOf),
		]) {
			expect((await rejection(write)).code).toBe("invalid_input");
		}
		expect(calls).toEqual([]);
	});

	it("maps each SDK refusal to its code and Studio's sentence", async () => {
		const cases: Array<
			[
				number,
				string,
				string,
				(
					api: DomainWriteCallables,
					detailOf: PaymentMethodDetailOf,
				) => Promise<PaymentMethodDetail | PaymentMethodDeleted>,
				string,
				string,
			]
		> = [
			[
				404,
				"PAYMENT_METHOD_NOT_FOUND",
				`No payment method found with id: '${PM_ID}'`,
				(api, detailOf) => detachPaymentMethod(api, PM_ID, detailOf),
				"unknown_payment_method",
				`No payment method found with id: '${PM_ID}'`,
			],
			[
				404,
				"CUSTOMER_NOT_FOUND",
				`No customer found with id: '${CUSTOMER_ID}'`,
				(api, detailOf) =>
					createPaymentMethod(
						api,
						{ customer_id: CUSTOMER_ID, phone_number: "+254712345678" },
						detailOf,
					),
				"invalid_input",
				NO_CUSTOMER,
			],
			[
				400,
				"PAYMENT_METHOD_IN_USE",
				`Payment method '${PM_ID}' is the default payment method on an active subscription and cannot be detached`,
				(api, detailOf) => detachPaymentMethod(api, PM_ID, detailOf),
				"invalid_input",
				IN_USE,
			],
			[
				400,
				"PAYMENT_METHOD_IN_USE",
				`Payment method '${PM_ID}' is referenced by an active subscription and cannot be deleted`,
				(api) => deletePaymentMethod(api, PM_ID),
				"invalid_input",
				IN_USE,
			],
			[
				400,
				"PAYMENT_METHOD_IN_USE",
				`Payment method '${PM_ID}' must be detached before it can be deleted`,
				(api) => deletePaymentMethod(api, PM_ID),
				"invalid_input",
				DETACH_BEFORE_DELETE,
			],
			[
				400,
				"PAYMENT_METHOD_ALREADY_EXISTS",
				"A payment method with phone number '+254712345678' already exists for this customer",
				(api, detailOf) =>
					createPaymentMethod(
						api,
						{ customer_id: CUSTOMER_ID, phone_number: "+254712345678" },
						detailOf,
					),
				"invalid_input",
				ALREADY_EXISTS,
			],
			[
				409,
				"PAYMENT_METHOD_ALREADY_ATTACHED",
				`Payment method '${PM_ID}' is no longer available for attachment`,
				(api, detailOf) =>
					attachPaymentMethod(
						api,
						PM_ID,
						{ customer_id: CUSTOMER_ID },
						detailOf,
					),
				"invalid_input",
				ALREADY_ATTACHED,
			],
			[
				400,
				"PAYMENT_METHOD_ALREADY_DETACHED",
				`Payment method '${PM_ID}' is already detached`,
				(api, detailOf) => detachPaymentMethod(api, PM_ID, detailOf),
				"invalid_input",
				ALREADY_DETACHED,
			],
			[
				409,
				"PAYMENT_METHOD_DEFAULT_CONFLICT",
				"This customer already has a default payment method",
				(api, detailOf) =>
					createPaymentMethod(
						api,
						{ customer_id: CUSTOMER_ID, phone_number: "+254712345678" },
						detailOf,
					),
				"invalid_input",
				"This customer already has a default payment method",
			],
		];

		for (const [status, sdkCode, sentence, write, code, message] of cases) {
			const { api, detailOf, calls } = paymentMethodApi(async () => {
				throw apiError(status, sdkCode, sentence);
			});
			const error = await rejection(async () => write(api, detailOf));
			expect([sdkCode, error.code, error.message]).toEqual([
				sdkCode,
				code,
				message,
			]);
			expect(calls.some((call) => call.op === "detail")).toBe(false);
		}
	});

	it("refuses to put an answer that is not a payment method on the wire", async () => {
		const { api, detailOf } = paymentMethodApi(async () => ({
			object: "list",
			data: [],
		}));

		for (const write of [
			() =>
				createPaymentMethod(
					api,
					{ customer_id: CUSTOMER_ID, phone_number: "+254712345678" },
					detailOf,
				),
			() => detachPaymentMethod(api, PM_ID, detailOf),
			() => deletePaymentMethod(api, PM_ID),
		]) {
			expect((await rejection(write)).code).toBe("write_failed");
		}
	});

	const sdkMethod = {
		id: PM_ID,
		object: "payment_method",
		customer_id: CUSTOMER_ID,
		phone_number: "+254712345678",
		provider: "DARAJA",
		is_default: false,
		last_used_at: null,
		deleted: false,
		deleted_at: null,
		metadata: { label: "Work" },
		created_at: 1_789_000_000,
		updated_at: 1_789_000_060,
	};

	it("answers a write that happened from its own answer when the detail read fails", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const { api, detailOf } = paymentMethodApi(
			async () => sdkMethod,
			unreadable,
		);
		let loaded = false;
		const readBeforeUpdate: PaymentMethodDetailOf = async (id) => {
			if (loaded) return unreadable(id);
			loaded = true;
			return detail;
		};
		const fromAnswer: PaymentMethodDetail = {
			paymentMethod: {
				id: PM_ID,
				state: "attached",
				provider: "DARAJA",
				payerType: "phone",
				network: null,
				phoneNumber: "+254712345678",
				customerId: CUSTOMER_ID,
				customerName: null,
				lastUsedAt: null,
				createdAt: new Date(1_789_000_000_000).toISOString(),
				metadata: { label: "Work" },
				deletedAt: null,
				updatedAt: new Date(1_789_000_060_000).toISOString(),
			},
			subscriptions: [],
			invoices: [],
			events: [],
		};

		try {
			for (const [write, run] of [
				[
					"create",
					() =>
						createPaymentMethod(
							api,
							{ customer_id: CUSTOMER_ID, phone_number: "+254712345678" },
							detailOf,
						),
				],
				[
					"update",
					() =>
						updatePaymentMethod(
							api,
							PM_ID,
							{ metadata: { label: "Work" } },
							readBeforeUpdate,
						),
				],
				[
					"attach",
					() =>
						attachPaymentMethod(
							api,
							PM_ID,
							{ customer_id: CUSTOMER_ID },
							detailOf,
						),
				],
				["detach", () => detachPaymentMethod(api, PM_ID, detailOf)],
			] as const) {
				expect(await run(), write).toEqual(fromAnswer);
			}
			expect(logged).toHaveBeenCalledWith(
				expect.stringContaining("the detail read failed"),
			);
		} finally {
			logged.mockRestore();
		}
	});

	it("keeps the detail read's error when the answer is too thin to stand in for it", async () => {
		const { api, detailOf } = paymentMethodApi(
			async () => ({ id: PM_ID, object: "payment_method" }),
			unreadable,
		);

		await expect(detachPaymentMethod(api, PM_ID, detailOf)).rejects.toThrow(
			"the detail read failed",
		);
	});
});

describe("making a payment method the default without an instance", () => {
	const attached: PaymentMethodDetail = {
		...detail,
		paymentMethod: { ...detail.paymentMethod, state: "attached" },
	};
	const detached: PaymentMethodDetail = {
		...detail,
		paymentMethod: {
			...detail.paymentMethod,
			state: "detached",
			customerId: null,
			customerName: null,
		},
	};
	const deleted: PaymentMethodDetail = {
		...detached,
		paymentMethod: {
			...detached.paymentMethod,
			state: "deleted",
			deletedAt: "2026-09-15T12:00:00.000Z",
		},
	};

	it("writes the default onto the method's customer, then answers the fresh detail", async () => {
		const reads = [attached, detail];
		const { api, detailOf, calls } = paymentMethodApi(
			async () => ({ id: CUSTOMER_ID, object: "customer" }),
			async () => reads.shift() ?? detail,
		);

		expect(await makeDefaultPaymentMethod(api, PM_ID, detailOf)).toEqual(
			detail,
		);
		expect(calls.map((call) => [call.op, call.context])).toEqual([
			["detail", { params: { id: PM_ID } }],
			[
				"customers.update",
				{
					params: { id: CUSTOMER_ID },
					body: { default_payment_method: PM_ID },
				},
			],
			["detail", { params: { id: PM_ID } }],
		]);
	});

	it("refuses a detached, deleted, unknown or malformed method before writing the customer", async () => {
		const cases: Array<
			[string, string, PaymentMethodDetailOf, string, string | null]
		> = [
			[
				"detached",
				PM_ID,
				async () => detached,
				"invalid_input",
				ATTACH_BEFORE_DEFAULT,
			],
			["deleted", PM_ID, async () => deleted, "unknown_payment_method", null],
			[
				"unknown",
				PM_ID,
				async () => {
					throw new StudioDomainError(
						"unknown_payment_method",
						`no payment method "${PM_ID}" on this instance.`,
					);
				},
				"unknown_payment_method",
				null,
			],
			[
				"malformed",
				"pm_zzz",
				async () => detail,
				"unknown_payment_method",
				null,
			],
		];

		for (const [label, id, read, code, message] of cases) {
			const { api, detailOf, calls } = paymentMethodApi(refuse, read);
			const error = await rejection(() =>
				makeDefaultPaymentMethod(api, id, detailOf),
			);
			expect(error.code, label).toBe(code);
			if (message !== null) expect(error.message, label).toBe(message);
			expect(
				calls.some((call) => call.op === "customers.update"),
				label,
			).toBe(false);
		}
	});

	it("names a method that left its customer after the read unknown_payment_method, and a gone customer unknown_customer", async () => {
		const raced = paymentMethodApi(
			async () => {
				throw new Error("Payment method not found");
			},
			async () => attached,
		);
		expect(
			(
				await rejection(() =>
					makeDefaultPaymentMethod(raced.api, PM_ID, raced.detailOf),
				)
			).code,
		).toBe("unknown_payment_method");

		const gone = paymentMethodApi(
			async () => {
				throw apiError(
					404,
					"NOT_FOUND",
					`No customer found with id: '${CUSTOMER_ID}'`,
				);
			},
			async () => attached,
		);
		expect(
			(
				await rejection(() =>
					makeDefaultPaymentMethod(gone.api, PM_ID, gone.detailOf),
				)
			).code,
		).toBe("unknown_customer");
	});

	it("answers the method as the default when the read after the write fails", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		let reads = 0;
		const { api, detailOf } = paymentMethodApi(
			async () => ({ id: CUSTOMER_ID, object: "customer" }),
			async (id) => {
				reads += 1;
				return reads === 1 ? attached : unreadable(id);
			},
		);

		try {
			expect(await makeDefaultPaymentMethod(api, PM_ID, detailOf)).toEqual(
				detail,
			);
			expect(logged).toHaveBeenCalledWith(
				expect.stringContaining("the detail read failed"),
			);
		} finally {
			logged.mockRestore();
		}
	});
});

const writeSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(writeSkip !== null)(
	"payment method writes (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$api: DomainWriteCallables;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;
		let detailOf: PaymentMethodDetailOf;
		let ada = "";
		let brian = "";
		let personal = "";
		let work = "";
		let spare = "";

		const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");
		const eventTypes = (found: PaymentMethodDetail): string[] =>
			found.events.map((event) => event.type);

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();

			process.env.SENLY_STUDIO = "1";
			process.env.SENLY_SECRET = "studio-payment-method-writes-test-secret";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: integration harness passes a real pg Pool and ioredis client into createSenly and narrows the returned handle to the fields read by this test.
			senly = createSenly({
				version: "2026-12-27",
				providers: {
					north: definePaymentProvider({
						id: "ring",
						name: "Ring Pay",
						version: 1,
						methods: {
							prompt: {
								network: "mobile",
								type: "mobile_money",
								flow: "PUSH_PROMPT",
								name: "Ring",
								currencies: ["KES"],
							},
						},
						callbacks: {
							event: { kind: "event", method: "POST", path: "/event" },
						},
						create() {
							const account = "shop";
							const sandbox = createProviderSandbox({
								account,
								nextAction: {
									type: "approve_on_phone",
									expiresAt: new Date(Date.now() + 60_000),
								},
							});
							return {
								account,
								collect: sandbox.collect,
								callbacks: {
									event: {
										verify: () => false,
										handle: () => {
											throw new Error("Unexpected provider callback");
										},
									},
								},
							};
						},
					})(),
				},
				appName: "studio-payment-method-writes-test",
				baseURL: "http://127.0.0.1:4983",
				database: kit.pool,
				// SAFETY: ioredis Redis satisfies the structural client interface expected by ioRedisAdapter across workspace type versions.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			ctx = await senly.$context;
			detailOf = (id) => readPaymentMethodDetail(ctx, id);

			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
			brian = (
				await kit.internalAdapter.createCustomer({
					email: "brian@example.com",
					first_name: "Brian",
					last_name: "Kernighan",
				})
			).id;
		}, 240_000);

		afterAll(async () => {
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("makes a customer's first method its default, evented and audited like an api write", async () => {
			const created = await createPaymentMethod(
				senly.$api,
				{
					customer_id: ada,
					phone_number: "+254712345678",
					metadata: { label: "Personal" },
				},
				detailOf,
			);
			expect(created.paymentMethod).toMatchObject({
				id: expect.stringMatching(/^pm_[0-9a-f-]{36}$/i),
				state: "default",
				provider: "north",
				phoneNumber: "+254712345678",
				customerId: ada,
				customerName: "Ada Lovelace",
				metadata: { label: "Personal" },
			});
			expect(eventTypes(created)).toEqual(["payment_method.created"]);
			personal = created.paymentMethod.id;

			const audits = await kit.pool.query<{ count: number }>(
				`select count(*)::int as count from audit_logs
				 where object_type = 'payment_method' and object_id = $1`,
				[rowId(personal)],
			);
			expect(audits.rows[0]?.count).toBe(1);

			const second = await createPaymentMethod(
				senly.$api,
				{ customer_id: ada, phone_number: "+254733000111" },
				detailOf,
			);
			expect(second.paymentMethod.state).toBe("attached");
			work = second.paymentMethod.id;
		});

		it("refuses a duplicate number and an unknown customer without adding a method", async () => {
			const duplicate = await rejection(() =>
				createPaymentMethod(
					senly.$api,
					{ customer_id: ada, phone_number: "+254712345678" },
					detailOf,
				),
			);
			expect([duplicate.code, duplicate.message]).toEqual([
				"invalid_input",
				ALREADY_EXISTS,
			]);

			const stranger = await rejection(() =>
				createPaymentMethod(
					senly.$api,
					{
						customer_id: "cus_0199a0a0-0000-7000-8000-00000000dead",
						phone_number: "+254744000444",
					},
					detailOf,
				),
			);
			expect([stranger.code, stranger.message]).toEqual([
				"invalid_input",
				NO_CUSTOMER,
			]);

			const rows = await kit.pool.query<{ count: number }>(
				"select count(*)::int as count from payment_methods",
			);
			expect(rows.rows[0]?.count).toBe(2);
		});

		it("edits a method's metadata and leaves its number alone", async () => {
			const updated = await updatePaymentMethod(
				senly.$api,
				work,
				{ metadata: { label: "Work" } },
				detailOf,
			);
			expect(updated.paymentMethod).toMatchObject({
				id: work,
				phoneNumber: "+254733000111",
				metadata: { label: "Work" },
			});
			expect(eventTypes(updated)[0]).toBe("payment_method.updated");
		});

		it("refuses to detach a method an active subscription charges, then detaches it and promotes the next", async () => {
			const subscription = await kit.pool.query<{ id: string }>(
				`insert into subscriptions
				 (currency, id, customer_id, payment_method_id, status, current_period_start,
				  current_period_end, updated_at)
				 values ('KES', gen_random_uuid(), $1, $2, 'ACTIVE', now(), now() + interval '30 days', now())
				 returning id`,
				[rowId(ada), rowId(personal)],
			);
			const subscriptionId = subscription.rows[0]?.id ?? "";

			const charged = await readPaymentMethodDetail(ctx, personal);
			expect(charged.subscriptions.map((row) => [row.id, row.status])).toEqual([
				[`sub_${subscriptionId}`, "ACTIVE"],
			]);

			const refused = await rejection(() =>
				detachPaymentMethod(senly.$api, personal, detailOf),
			);
			expect([refused.code, refused.message]).toEqual([
				"invalid_input",
				IN_USE,
			]);

			await kit.pool.query(
				"update subscriptions set status = 'CANCELED' where id = $1",
				[subscriptionId],
			);
			const detached = await detachPaymentMethod(
				senly.$api,
				personal,
				detailOf,
			);
			expect(detached.paymentMethod).toMatchObject({
				state: "detached",
				customerId: null,
				customerName: null,
			});
			expect(detached.subscriptions).toEqual([]);
			expect(eventTypes(detached)[0]).toBe("payment_method.detached");

			const promoted = await readPaymentMethodDetail(ctx, work);
			expect(promoted.paymentMethod.state).toBe("default");

			const again = await rejection(() =>
				detachPaymentMethod(senly.$api, personal, detailOf),
			);
			expect([again.code, again.message]).toEqual([
				"invalid_input",
				ALREADY_DETACHED,
			]);
		});

		it("attaches a detached method to another customer, and refuses one already attached", async () => {
			const attached = await attachPaymentMethod(
				senly.$api,
				personal,
				{ customer_id: brian },
				detailOf,
			);
			expect(attached.paymentMethod).toMatchObject({
				state: "default",
				customerId: brian,
				customerName: "Brian Kernighan",
			});
			expect(eventTypes(attached)[0]).toBe("payment_method.attached");

			const taken = await rejection(() =>
				attachPaymentMethod(
					senly.$api,
					personal,
					{ customer_id: ada },
					detailOf,
				),
			);
			expect([taken.code, taken.message]).toEqual([
				"invalid_input",
				ALREADY_ATTACHED,
			]);

			const created = await createPaymentMethod(
				senly.$api,
				{ customer_id: ada, phone_number: "+254799000333" },
				detailOf,
			);
			spare = created.paymentMethod.id;
			await detachPaymentMethod(senly.$api, spare, detailOf);
			const stranger = await rejection(() =>
				attachPaymentMethod(
					senly.$api,
					spare,
					{ customer_id: "cus_0199a0a0-0000-7000-8000-00000000dead" },
					detailOf,
				),
			);
			expect([stranger.code, stranger.message]).toEqual([
				"invalid_input",
				NO_CUSTOMER,
			]);
		});

		it("refuses to delete an attached method, then deletes a detached one", async () => {
			const refused = await rejection(() =>
				deletePaymentMethod(senly.$api, work),
			);
			expect([refused.code, refused.message]).toEqual([
				"invalid_input",
				DETACH_BEFORE_DELETE,
			]);

			expect(await deletePaymentMethod(senly.$api, spare)).toEqual({
				id: spare,
				deleted: true,
			});

			const removed = await readPaymentMethodDetail(ctx, spare);
			expect(removed.paymentMethod.state).toBe("deleted");
			expect(removed.paymentMethod.deletedAt).not.toBeNull();
			expect(eventTypes(removed)[0]).toBe("payment_method.deleted");

			const live = await readPaymentMethods(ctx, { limit: 50 });
			expect(live.data.map((row) => row.id)).toEqual([work, personal]);
			const deleted = await readPaymentMethods(ctx, {
				limit: 50,
				state: ["deleted"],
			});
			expect(deleted.data.map((row) => row.id)).toEqual([spare]);

			const again = await rejection(() =>
				deletePaymentMethod(senly.$api, spare),
			);
			expect(again.code).toBe("unknown_payment_method");
		});

		it("makes an attached method the default, and detaches, reattaches and detaches it again", async () => {
			const created = await createPaymentMethod(
				senly.$api,
				{ customer_id: ada, phone_number: "+254700111222" },
				detailOf,
			);
			const fresh = created.paymentMethod.id;
			expect(created.paymentMethod.state).toBe("attached");

			const made = await makeDefaultPaymentMethod(senly.$api, fresh, detailOf);
			expect(made.paymentMethod).toMatchObject({
				id: fresh,
				state: "default",
				customerId: ada,
				customerName: "Ada Lovelace",
			});
			expect(
				(await readPaymentMethodDetail(ctx, work)).paymentMethod.state,
			).toBe("attached");

			const detached = await detachPaymentMethod(senly.$api, fresh, detailOf);
			expect(detached.paymentMethod.state).toBe("detached");
			const refused = await rejection(() =>
				makeDefaultPaymentMethod(senly.$api, fresh, detailOf),
			);
			expect([refused.code, refused.message]).toEqual([
				"invalid_input",
				ATTACH_BEFORE_DEFAULT,
			]);

			const reattached = await attachPaymentMethod(
				senly.$api,
				fresh,
				{ customer_id: ada },
				detailOf,
			);
			expect(reattached.paymentMethod.state).toBe("attached");
			const again = await detachPaymentMethod(senly.$api, fresh, detailOf);
			expect(again.paymentMethod.state).toBe("detached");
			expect(
				eventTypes(again).filter((type) => type === "payment_method.detached"),
			).toHaveLength(2);

			for (const id of [spare, "pm_0199a0a0-0000-7000-8000-00000000beef"]) {
				const missing = await rejection(() =>
					makeDefaultPaymentMethod(senly.$api, id, detailOf),
				);
				expect(missing.code, id).toBe("unknown_payment_method");
			}
		});

		it("names a method that does not exist unknown_payment_method", async () => {
			const missing = "pm_0199a0a0-0000-7000-8000-00000000beef";
			const error = await rejection(() =>
				updatePaymentMethod(
					senly.$api,
					missing,
					{ metadata: { label: "Gone" } },
					detailOf,
				),
			);
			expect(error.code).toBe("unknown_payment_method");
		});
	},
);
