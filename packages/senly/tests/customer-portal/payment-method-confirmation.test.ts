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
import type { PaymentContext } from "@/core/types/context";
import type { RedisClient } from "@/core/types/redis";
import {
	createInactivePaymentRegistry,
	inactiveRefusal,
} from "@/test-support/inactive-payment-registry";
import { withInitiationClaim } from "@/test-support/initiation-claim";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

type Row = Record<string, unknown>;

type InitiationJob = {
	type: string;
	data: { payment_intent_id: string; phone_number: string };
};

const CUSTOMER_ID = "cus_1";
const OLD_NUMBER = "+254714009011";
const NEW_NUMBER = "+254714009012";

class FakeInternalAdapter {
	paymentIntents = new Map<string, Row>();
	paymentMethods = new Map<string, Row>();
	subscriptions = new Map<string, Row>();
	customer: Row = {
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
			collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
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

	async createPaymentMethod({
		payer,
		...input
	}: Row & { payer: { type: string; value: string } }) {
		const method = {
			id: `pm_${++this.seq}`,
			...input,
			phone_number: payer.value,
		};
		this.paymentMethods.set(method.id as string, method);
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

	async createPaymentIntent(input: Row) {
		const intent = {
			id: `pi_${++this.seq}`,
			status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
			provider: "daraja",
			test_clock_id: null,
			provider_metadata: null,
			provider_transaction_id: null,
			last_error: null,
			...input,
		};
		this.paymentIntents.set(intent.id, intent);
		return intent;
	}

	async updatePaymentIntent(id: string, data: Row) {
		const intent = this.paymentIntents.get(id);
		if (!intent) return null;
		const updated = { ...intent, ...data };
		this.paymentIntents.set(id, updated);
		return updated;
	}

	async confirmPaymentIntent(id: string) {
		const intent = this.paymentIntents.get(id);
		if (!intent) return null;
		const confirmed = { ...intent, status: PaymentIntentStatus.PROCESSING };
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

	async updateCustomer(_id: string, patch: Row) {
		this.customer = { ...this.customer, ...patch };
		return this.customer;
	}

	async findSubscriptionsByCustomer() {
		return [...this.subscriptions.values()];
	}

	async lockSubscription() {}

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

	async createEvent(input: Row) {
		return { id: `evt_${++this.seq}`, ...input };
	}

	async createAuditLog() {}
}

const withAttemptStore = (fake: FakeInternalAdapter) => {
	for (const [key, value] of Object.entries(withInitiationClaim(fake))) {
		if (!(key in fake)) Object.defineProperty(fake, key, { value });
	}
	return fake;
};

const initiated: Array<{ attempt_id?: string; payment_intent_id?: string }> =
	[];
const paymentQueue = {
	async add(_name: string, job: InitiationJob) {
		if (job.type === "attempt_send" || job.type === "payment_initiation") {
			initiated.push(job.data);
		}
	},
};

const memoryRedis = {
	async consumeAll(buckets: Parameters<RedisClient["consumeAll"]>[0]) {
		return buckets.map(({ maxRequests, windowSeconds }) => ({
			admitted: true,
			count: 0,
			remaining: maxRequests,
			reset: Date.now() + windowSeconds * 1000,
		}));
	},
};

const portal: PortalSession = {
	sessionId: "cps_1",
	expiresAt: 0,
	// SAFETY: the portal actions read only the customer id from the session's customer.
	customer: { id: CUSTOMER_ID } as PortalSession["customer"],
};

let internalAdapter: FakeInternalAdapter;
let ctx: PortalRouteContext;

beforeEach(() => {
	initiated.length = 0;
	internalAdapter = new FakeInternalAdapter();
	ctx = {
		context: {
			options: { version: "2026-11-26", redis: memoryRedis },
			version: "2026-11-26",
			appName: "test",
			baseURL: "https://merchant.example.com",
			adapter: { transaction: async (fn: (trx: unknown) => unknown) => fn({}) },
			internalAdapter: withAttemptStore(internalAdapter),
			paymentRegistry: createTestPaymentRegistry(),
			internalQueues: { payment: paymentQueue },
			runtimeEvents: { emit: (value: unknown) => value },
			secret: "whsec_test",
			requestId: "portal-confirmation-test",
			plugins: [],
			pluginEvents: {},
			logger: {
				logWarning: () => {},
				debug: () => {},
				info: () => {},
				warn: () => {},
				error: () => {},
			},
			// SAFETY: the fake covers the context members that these two portal actions read.
		} as unknown as PaymentContext,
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

	test("a second completion of the same prompt changes nothing", async () => {
		await addPortalPaymentMethod(ctx, portal, { phone_number: NEW_NUMBER });
		internalAdapter.succeed("pi_1");
		await completePaymentMethodConfirmation(ctx, "pi_1");

		await completePaymentMethodConfirmation(ctx, "pi_1");

		expect(internalAdapter.paymentMethods.size).toBe(2);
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
		internalAdapter.succeed(other.id as string);

		await completePaymentMethodConfirmation(ctx, other.id as string);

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
