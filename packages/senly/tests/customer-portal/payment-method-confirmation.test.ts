import { PaymentIntentStatus } from "@senly/shared";
import { beforeEach, describe, expect, test, vi } from "vitest";

import {
	addPortalPaymentMethod,
	completePaymentMethodConfirmation,
	PAYMENT_METHOD_CONFIRMATION_KIND,
} from "@/core/customer-portal/payment-method-confirmation";

const { commitDefaultChange, initiateProviderPaymentOrFail } = vi.hoisted(
	() => ({
		commitDefaultChange: vi.fn(),
		initiateProviderPaymentOrFail: vi.fn(),
	}),
);

vi.mock("@/core/customer-portal/actions", async (importOriginal) => ({
	...(await importOriginal<object>()),
	commitDefaultChange,
}));
vi.mock(
	"@/core/payments/initiate-provider-payment",
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		initiateProviderPaymentOrFail,
	}),
);
vi.mock("@/core/payments/stk-prompt-limit", async (importOriginal) => ({
	...(await importOriginal<object>()),
	consumeStkPromptAllowance: vi.fn(),
}));
vi.mock("@/core/atom/atomic-state-change", () => ({
	atomicStateChange: async (
		_adapter: unknown,
		_internalAdapter: unknown,
		change: { execute: () => Promise<unknown> },
	) => ({ result: await change.execute() }),
}));

const portal = {
	sessionId: "cps_1",
	expiresAt: 0,
	customer: { id: "cus_1" },
} as never;

const intent = (overrides: Record<string, unknown> = {}) => ({
	id: "pi_1",
	status: PaymentIntentStatus.PROCESSING,
	phone_number: "+254714009012",
	customer_id: "cus_1",
	amount: 100,
	metadata: { kind: PAYMENT_METHOD_CONFIRMATION_KIND },
	provider_metadata: null,
	provider_transaction_id: null,
	last_error: null,
	test_clock_id: null,
	...overrides,
});

const contextWith = (internalAdapter: Record<string, unknown>) =>
	({
		context: {
			internalAdapter,
			adapter: {},
			version: "2026-08-27",
			internalQueues: {},
		},
	}) as never;

beforeEach(() => {
	vi.clearAllMocks();
	commitDefaultChange.mockResolvedValue({ id: "pm_1", is_default: true });
});

describe("addPortalPaymentMethod", () => {
	test("makes a saved number the default at once with a 201 and sends no prompt", async () => {
		const ctx = contextWith({
			findPaymentMethodByCustomerPhone: async () => ({ id: "pm_1" }),
		});

		const result = await addPortalPaymentMethod(ctx, portal, {
			phone_number: "+254714009011",
		});

		expect(result.status).toBe(201);
		expect(commitDefaultChange).toHaveBeenCalledTimes(1);
		expect(initiateProviderPaymentOrFail).not.toHaveBeenCalled();
	});

	test("answers 202 for a new number, sends one KES 1 prompt and moves no subscription", async () => {
		const created = intent({ status: "REQUIRES_CONFIRMATION" });
		const createPaymentIntent = vi.fn(async () => created);
		const ctx = contextWith({
			findPaymentMethodByCustomerPhone: async () => null,
			findPaymentIntentsByCustomer: async () => [],
			createPaymentIntent,
			confirmPaymentIntent: async () => intent(),
			createEvent: async () => ({ id: "evt_1", api_version: "2026-08-27" }),
			createAuditLog: async () => ({}),
		});

		const result = await addPortalPaymentMethod(ctx, portal, {
			phone_number: "+254714009012",
		});

		expect(result.status).toBe(202);
		expect(result.body).toMatchObject({
			object: "payment_method_confirmation",
			status: "pending",
			payment_intent_id: "pi_1",
		});
		expect(createPaymentIntent).toHaveBeenCalledWith(
			expect.objectContaining({
				amount: 100,
				phone_number: "+254714009012",
				customer_id: "cus_1",
				metadata: expect.objectContaining({
					kind: PAYMENT_METHOD_CONFIRMATION_KIND,
				}),
			}),
		);
		expect(initiateProviderPaymentOrFail).toHaveBeenCalledTimes(1);
		expect(commitDefaultChange).not.toHaveBeenCalled();
	});

	test("a second request for the same number reuses the open prompt instead of sending another", async () => {
		const createPaymentIntent = vi.fn();
		const ctx = contextWith({
			findPaymentMethodByCustomerPhone: async () => null,
			findPaymentIntentsByCustomer: async () => [intent()],
			createPaymentIntent,
		});

		const result = await addPortalPaymentMethod(ctx, portal, {
			phone_number: "+254714009012",
		});

		expect(result.status).toBe(202);
		expect(result.body).toMatchObject({ payment_intent_id: "pi_1" });
		expect(createPaymentIntent).not.toHaveBeenCalled();
		expect(initiateProviderPaymentOrFail).not.toHaveBeenCalled();
	});
});

describe("completePaymentMethodConfirmation", () => {
	test("makes the confirmed number the default once the prompt succeeded", async () => {
		const ctx = contextWith({
			findPaymentIntentById: async () =>
				intent({ status: PaymentIntentStatus.SUCCEEDED }),
			findCustomerById: async () => ({ id: "cus_1", deleted_at: null }),
		});

		await completePaymentMethodConfirmation(ctx, "pi_1");

		expect(commitDefaultChange).toHaveBeenCalledWith(
			ctx,
			expect.objectContaining({ customer: { id: "cus_1", deleted_at: null } }),
			"",
			{
				phoneNumber: "+254714009012",
				portalAction: "payment_method.confirm",
			},
		);
	});

	test.each([
		["a prompt still waiting", { status: PaymentIntentStatus.PROCESSING }],
		["a failed prompt", { status: PaymentIntentStatus.FAILED }],
		[
			"a succeeded payment that is not a confirmation",
			{ status: PaymentIntentStatus.SUCCEEDED, metadata: {} },
		],
	])("changes nothing for %s", async (_name, overrides) => {
		const ctx = contextWith({
			findPaymentIntentById: async () => intent(overrides),
			findCustomerById: async () => ({ id: "cus_1", deleted_at: null }),
		});

		await completePaymentMethodConfirmation(ctx, "pi_1");

		expect(commitDefaultChange).not.toHaveBeenCalled();
	});

	test("changes nothing for a deleted customer", async () => {
		const ctx = contextWith({
			findPaymentIntentById: async () =>
				intent({ status: PaymentIntentStatus.SUCCEEDED }),
			findCustomerById: async () => ({ id: "cus_1", deleted_at: 1 }),
		});

		await completePaymentMethodConfirmation(ctx, "pi_1");

		expect(commitDefaultChange).not.toHaveBeenCalled();
	});
});
