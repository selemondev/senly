import {
	CollectionMethod,
	PaymentIntentStatus,
	SubscriptionStatus,
} from "@senly/shared";
import { beforeEach, describe, expect, test } from "vitest";

import {
	addPortalPaymentMethod,
	completePaymentMethodConfirmation,
	PAYMENT_METHOD_CONFIRMATION_KIND,
} from "@/core/customer-portal/payment-method-confirmation";
import type {
	PortalRouteContext,
	PortalSession,
} from "@/core/customer-portal/session";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBTransactionAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	PaymentJobData,
} from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";
import type { Metadata } from "@/core/utils/metadata";
import {
	createInactivePaymentRegistry,
	inactiveRefusal,
} from "@/test-support/inactive-payment-registry";
import {
	type IntentPatch,
	withInitiationClaim,
} from "@/test-support/initiation-claim";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

type PaymentIntentCreateInput = Partial<
	Parameters<InternalAdapter["createPaymentIntent"]>[0]
>;
type PaymentMethodCreateInput = Parameters<
	InternalAdapter["createPaymentMethod"]
>[0];
type CustomerUpdateInput = Parameters<InternalAdapter["updateCustomer"]>[1];
type EventCreateInput = Parameters<InternalAdapter["createEvent"]>[0];

type PaymentIntentRow = Omit<PaymentIntentCreateInput, "metadata"> &
	Omit<IntentPatch, "completed_at" | "canceled_at" | "metadata"> & {
		id: string;
		status: PaymentIntentStatus;
		provider: string;
		test_clock_id: string | null;
		metadata?: Metadata;
		completed_at?: number | null;
		canceled_at?: number | null;
	};

type PaymentMethodRow = {
	id: string;
	customer_id?: string;
	phone_number: string;
	provider?: string;
};

type SubscriptionRow = {
	id: string;
	status: SubscriptionStatus;
	collection_method: CollectionMethod;
	days_until_due: number | null;
	payment_method_id: string;
};

type CustomerRow = {
	id: string;
	deleted_at: number | null;
	default_payment_method: string | null;
};

const CUSTOMER_ID = "cus_1";
const OLD_NUMBER = "+254714009011";
const NEW_NUMBER = "+254714009012";

class FakeInternalAdapter {
	paymentIntents = new Map<string, PaymentIntentRow>();
	paymentMethods = new Map<string, PaymentMethodRow>();
	subscriptions = new Map<string, SubscriptionRow>();
	customer: CustomerRow = {
		id: CUSTOMER_ID,
		deleted_at: null,
		default_payment_method: "pm_old",
	};
	seq = 0;

	constructor() {
		this.paymentMethods.set("pm_old", {
			id: "pm_old",
			customer_id: CUSTOMER_ID,
			phone_number: OLD_NUMBER,
			provider: "DARAJA",
		});
		this.subscriptions.set("sub_1", {
			id: "sub_1",
			status: SubscriptionStatus.ACTIVE,
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: null,
			payment_method_id: "pm_old",
		});
	}

	async findPaymentMethodByCustomerPayer(
		customerId: string,
		payer: { type: string; value: string },
	) {
		return (
			[...this.paymentMethods.values()].find(
				(method) =>
					method.customer_id === customerId &&
					method.phone_number === payer.value,
			) ?? null
		);
	}

	async findPaymentMethodById(id: string) {
		return this.paymentMethods.get(id) ?? null;
	}

	async createPaymentMethod({ payer, ...input }: PaymentMethodCreateInput) {
		const method: PaymentMethodRow = {
			id: `pm_${++this.seq}`,
			customer_id: input.customer_id,
			provider: input.provider,
			phone_number: payer.value,
		};
		this.paymentMethods.set(method.id, method);
		return method;
	}

	async findPaymentIntentsByCustomer(customerId: string, status?: string) {
		return [...this.paymentIntents.values()].filter(
			(intent) =>
				intent.customer_id === customerId &&
				(status === undefined || intent.status === status),
		);
	}

	async findPaymentIntentById(id: string) {
		return this.paymentIntents.get(id) ?? null;
	}

	async createPaymentIntent(input: PaymentIntentCreateInput) {
		const intent: PaymentIntentRow = {
			id: `pi_${++this.seq}`,
			status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
			provider: "daraja",
			test_clock_id: null,
			provider_metadata: undefined,
			provider_transaction_id: undefined,
			last_error: null,
			...input,
		};
		this.paymentIntents.set(intent.id, intent);
		return intent;
	}

	async updatePaymentIntent(id: string, data: IntentPatch) {
		const intent = this.paymentIntents.get(id);
		if (!intent) {
			throw new Error(`PaymentIntent ${id} not found`);
		}
		const { completed_at, canceled_at, ...rest } = data;
		const updated: PaymentIntentRow = {
			...intent,
			...rest,
			completed_at: completed_at ? completed_at.getTime() : intent.completed_at,
			canceled_at: canceled_at ? canceled_at.getTime() : intent.canceled_at,
		};
		this.paymentIntents.set(id, updated);
		return updated;
	}

	async confirmPaymentIntent(id: string) {
		const intent = this.paymentIntents.get(id);
		if (!intent) return null;
		const confirmed: PaymentIntentRow = {
			...intent,
			status: PaymentIntentStatus.PROCESSING,
		};
		this.paymentIntents.set(id, confirmed);
		return confirmed;
	}

	succeed(id: string) {
		const intent = this.paymentIntents.get(id);
		if (intent) {
			this.paymentIntents.set(id, {
				...intent,
				status: PaymentIntentStatus.SUCCEEDED,
			});
		}
	}

	async findCustomerById() {
		return this.customer;
	}

	async lockCustomer() {}

	async updateCustomer(_id: string, patch: CustomerUpdateInput) {
		if (patch.default_payment_method !== undefined) {
			this.customer = {
				...this.customer,
				default_payment_method: patch.default_payment_method,
			};
		}
		return this.customer;
	}

	async findSubscriptionsByCustomer() {
		return [...this.subscriptions.values()];
	}

	async lockSubscription(id: string) {
		return this.subscriptions.get(id)?.status ?? null;
	}

	async moveSubscriptionPaymentMethod(id: string, methodId: string) {
		const subscription = this.subscriptions.get(id);
		if (!subscription) return false;
		this.subscriptions.set(id, {
			...subscription,
			payment_method_id: methodId,
		});
		return true;
	}

	async findSubscriptionById(id: string) {
		return this.subscriptions.get(id) ?? null;
	}

	async findWebhookDeliveriesByEvent() {
		return [];
	}

	async createEvent(input: EventCreateInput) {
		return { id: `evt_${++this.seq}`, ...input };
	}

	async createAuditLog() {
		return {};
	}
}

const toInternalAdapter = (
	fake: FakeInternalAdapter,
): PaymentContext["internalAdapter"] => {
	const claim = withInitiationClaim(fake);
	return partialFake<PaymentContext["internalAdapter"]>({
		...claim,
		findPaymentMethodByCustomerPayer: (customerId, payer) =>
			fake.findPaymentMethodByCustomerPayer(customerId, payer),
		findPaymentMethodById: (id) => fake.findPaymentMethodById(id),
		createPaymentMethod: (input) => fake.createPaymentMethod(input),
		findPaymentIntentsByCustomer: (customerId, status) =>
			fake.findPaymentIntentsByCustomer(customerId, status),
		findPaymentIntentById: (id) => fake.findPaymentIntentById(id),
		createPaymentIntent: (input) => fake.createPaymentIntent(input),
		updatePaymentIntent: (id, data) => fake.updatePaymentIntent(id, data),
		confirmPaymentIntent: (id) => fake.confirmPaymentIntent(id),
		findCustomerById: () => fake.findCustomerById(),
		lockCustomer: () => fake.lockCustomer(),
		updateCustomer: (id, patch) => fake.updateCustomer(id, patch),
		findSubscriptionsByCustomer: () => fake.findSubscriptionsByCustomer(),
		lockSubscription: (id) => fake.lockSubscription(id),
		moveSubscriptionPaymentMethod: (id, methodId) =>
			fake.moveSubscriptionPaymentMethod(id, methodId),
		findSubscriptionById: (id) => fake.findSubscriptionById(id),
		findWebhookDeliveriesByEvent: () => fake.findWebhookDeliveriesByEvent(),
		createEvent: (input) => fake.createEvent(input),
		createAuditLog: () => fake.createAuditLog(),
	});
};

const initiated: Array<{ attempt_id?: string; payment_intent_id?: string }> =
	[];
const paymentQueue = partialFake<InternalQueues["payment"]>({
	async add(_name: string, job: PaymentJobData) {
		if (job.type === "attempt_send" || job.type === "payment_initiation") {
			initiated.push(job.data);
		}
		return {};
	},
});

const memoryRedis = partialFake<RedisClient>({
	async consumeAll(buckets) {
		return buckets.map(({ maxRequests, windowSeconds }) => ({
			admitted: true,
			count: 0,
			remaining: maxRequests,
			reset: Date.now() + windowSeconds * 1000,
		}));
	},
});

const portal: PortalSession = {
	sessionId: "cps_1",
	expiresAt: 0,
	customer: partialFake<PortalSession["customer"]>({ id: CUSTOMER_ID }),
};

let internalAdapter: FakeInternalAdapter;
let ctx: PortalRouteContext;

beforeEach(() => {
	initiated.length = 0;
	internalAdapter = new FakeInternalAdapter();
	ctx = {
		context: partialFake<PaymentContext & { requestId: string }>({
			options: { version: "2026-11-26", redis: memoryRedis },
			version: "2026-11-26",
			appName: "test",
			baseURL: "https://merchant.example.com",
			adapter: {
				transaction: async (fn) => fn(partialFake<DBTransactionAdapter>({})),
			},
			internalAdapter: toInternalAdapter(internalAdapter),
			paymentRegistry: createTestPaymentRegistry(),
			internalQueues: { payment: paymentQueue },
			runtimeEvents: { emit: <T>(value: T) => value },
			secret: "whsec_test",
			requestId: "portal-confirmation-test",
			plugins: [],
			pluginEvents: {},
			logger: {
				logWarning: () => {},
				info: () => {},
				warn: () => {},
				error: () => {},
			},
		}),
	};
});

const subscriptionMethod = () =>
	internalAdapter.subscriptions.get("sub_1")?.payment_method_id;

describe("adding a number in the customer portal", () => {
	test("a number the customer already saved becomes the default at once and sends no prompt", async () => {
		const result = await addPortalPaymentMethod(ctx, portal, {
			phone_number: OLD_NUMBER,
		});

		expect(result.status).toBe(201);
		expect(initiated).toHaveLength(0);
		expect(internalAdapter.paymentIntents.size).toBe(0);
	});

	test("a new number answers 202, sends one KES 1 prompt and leaves the default and the subscription alone", async () => {
		const result = await addPortalPaymentMethod(ctx, portal, {
			phone_number: NEW_NUMBER,
		});

		expect(result.status).toBe(202);
		expect(result.body).toMatchObject({
			object: "payment_method_confirmation",
			status: "pending",
			payment_intent_id: "pi_1",
		});
		expect([...internalAdapter.paymentIntents.values()]).toEqual([
			expect.objectContaining({
				amount: 100,
				phone_number: NEW_NUMBER,
				customer_id: CUSTOMER_ID,
				metadata: expect.objectContaining({
					kind: PAYMENT_METHOD_CONFIRMATION_KIND,
				}),
			}),
		]);
		expect(initiated).toHaveLength(1);
		expect(initiated[0]).toEqual(
			expect.objectContaining({ attempt_id: expect.any(String) }),
		);
		expect([...internalAdapter.paymentMethods.keys()]).toEqual(["pm_old"]);
		expect(internalAdapter.customer.default_payment_method).toBe("pm_old");
		expect(subscriptionMethod()).toBe("pm_old");
	});

	test("a second request for the same number reuses the open prompt", async () => {
		await addPortalPaymentMethod(ctx, portal, { phone_number: NEW_NUMBER });

		const again = await addPortalPaymentMethod(ctx, portal, {
			phone_number: NEW_NUMBER,
		});

		expect(again.status).toBe(202);
		expect(again.body).toMatchObject({ payment_intent_id: "pi_1" });
		expect(internalAdapter.paymentIntents.size).toBe(1);
		expect(initiated).toHaveLength(1);
	});

	test("a new number answers the buyer PAYMENT_METHOD_INACTIVE while M-PESA is inactive and sends no prompt", async () => {
		const inactive: PortalRouteContext = {
			...ctx,
			context: {
				...ctx.context,
				paymentRegistry: createInactivePaymentRegistry(),
			},
		};

		const refusal = await inactiveRefusal(() =>
			addPortalPaymentMethod(inactive, portal, { phone_number: NEW_NUMBER }),
		);

		expect(refusal).toEqual({
			status: 400,
			code: "PAYMENT_METHOD_INACTIVE",
			audience: "buyer",
		});
		expect(internalAdapter.paymentIntents.size).toBe(0);
		expect(initiated).toHaveLength(0);
	});
});

describe("approving the KES 1 prompt", () => {
	test("saves the number, makes it the default and moves the automatic subscription", async () => {
		await addPortalPaymentMethod(ctx, portal, { phone_number: NEW_NUMBER });
		internalAdapter.succeed("pi_1");

		await completePaymentMethodConfirmation(ctx, "pi_1");

		const saved = await internalAdapter.findPaymentMethodByCustomerPayer(
			CUSTOMER_ID,
			{ type: "phone", value: NEW_NUMBER },
		);
		expect(saved).not.toBeNull();
		expect(internalAdapter.customer.default_payment_method).toBe(saved?.id);
		expect(subscriptionMethod()).toBe(saved?.id);
	});

	test("a late confirmation preserves the customer's newer default and subscription number", async () => {
		await addPortalPaymentMethod(ctx, portal, { phone_number: NEW_NUMBER });
		internalAdapter.succeed("pi_1");
		await completePaymentMethodConfirmation(ctx, "pi_1");
		await addPortalPaymentMethod(ctx, portal, { phone_number: OLD_NUMBER });

		await completePaymentMethodConfirmation(ctx, "pi_1");

		expect(internalAdapter.paymentMethods.size).toBe(2);
		expect(internalAdapter.customer.default_payment_method).toBe("pm_old");
		expect(subscriptionMethod()).toBe("pm_old");
	});

	test("a prompt that has not succeeded moves nothing", async () => {
		await addPortalPaymentMethod(ctx, portal, { phone_number: NEW_NUMBER });

		await completePaymentMethodConfirmation(ctx, "pi_1");

		expect(internalAdapter.paymentMethods.size).toBe(1);
		expect(subscriptionMethod()).toBe("pm_old");
	});

	test("a succeeded payment that is not a confirmation moves nothing", async () => {
		const other = await internalAdapter.createPaymentIntent({
			amount: 100,
			customer_id: CUSTOMER_ID,
			phone_number: NEW_NUMBER,
			metadata: {},
		});
		internalAdapter.succeed(other.id);

		await completePaymentMethodConfirmation(ctx, other.id);

		expect(internalAdapter.paymentMethods.size).toBe(1);
		expect(subscriptionMethod()).toBe("pm_old");
	});

	test("a deleted customer gets no new default", async () => {
		await addPortalPaymentMethod(ctx, portal, { phone_number: NEW_NUMBER });
		internalAdapter.succeed("pi_1");
		internalAdapter.customer = { ...internalAdapter.customer, deleted_at: 1 };

		await completePaymentMethodConfirmation(ctx, "pi_1");

		expect(internalAdapter.paymentMethods.size).toBe(1);
	});
});
