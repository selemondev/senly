import { ApiError } from "@senly/errors";
import {
	beforeAll,
	afterAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { toCallError } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	requestAccountBalance,
	retrieveLatestAccountBalance,
} from "@/core/api/routes/payouts/index";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { payoutRegistry } from "@/test-support/payout-registry";
import {
	createTestDatabase,
	integrationUnavailableReason,
	type TestDatabase,
} from "@/test-support/pg-harness";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const expectApiError = async <T>(operation: () => Promise<T>) => {
	try {
		await operation();
	} catch (error) {
		const cause = toCallError(error);
		expect(cause).toBeInstanceOf(ApiError);
		if (!(cause instanceof ApiError)) throw new Error("Expected ApiError");
		return cause;
	}
	throw new Error("Expected ApiError");
};

type AccountBalanceBody = {
	object: string;
	app: string;
	read_at: number | null;
	completed_at: number | null;
	accounts: Array<{ name: string; currency: string; available: number }>;
};

type AccountBalanceRequestBody = {
	object: string;
	app: string;
	originator_conversation_id: string;
	conversation_id: string;
	requested_at: number;
};

describe.skipIf(integrationUnavailableReason() !== null)(
	"account balance routes",
	() => {
		let context: PaymentContext;
		let kit: TestDatabase;
		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120000);
		afterAll(async () => {
			await kit?.teardown();
		});
		const balance = vi.fn(async ({ reference }: { reference: string }) => ({
			kind: "started" as const,
			providerReference: "bank-" + reference,
		}));
		beforeEach(async () => {
			balance.mockClear();
			context = partialFake<PaymentContext & { requestId: string }>({
				paymentRegistry: await payoutRegistry({ balance }),
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				requestId: "account-balance-test",
				version: "2026-11-26",
				options: { version: "2026-11-26" },
			});
		});
		const request = async (body?: {
			app?: string;
		}): Promise<AccountBalanceRequestBody> => {
			// SAFETY: requestAccountBalance returns a callable endpoint matching DirectEndpoint.
			const requestRoute = requestAccountBalance(
				rateLimiters,
			) as DirectEndpoint;
			// SAFETY: asResponse: true makes the direct endpoint return a Web Response.
			const response = (await requestRoute({
				body,
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			})) as Response;
			// SAFETY: requestAccountBalance responds with an AccountBalanceRequestBody JSON payload.
			return (await response.json()) as AccountBalanceRequestBody;
		};

		const latest = async (query: {
			app?: string;
		}): Promise<AccountBalanceBody> => {
			// SAFETY: retrieveLatestAccountBalance returns a callable endpoint matching DirectEndpoint.
			const latestRoute = retrieveLatestAccountBalance(
				rateLimiters,
			) as DirectEndpoint;
			// SAFETY: asResponse: true makes the direct endpoint return a Web Response.
			const response = (await latestRoute({
				query,
				context,
				request: new Request("https://merchant.example.com"),
				asResponse: true,
			})) as Response;
			// SAFETY: retrieveLatestAccountBalance responds with an AccountBalanceBody JSON payload.
			return (await response.json()) as AccountBalanceBody;
		};

		test("omitted app selects the only account and preserves the provider acknowledgement", async () => {
			const ack = await request();
			expect(ack.app).toBe("treasury");
			expect(ack.conversation_id).toBe(
				"bank-" + ack.originator_conversation_id,
			);
			expect(balance).toHaveBeenCalledTimes(1);
			expect(await latest({ app: "treasury" })).toEqual({
				object: "account_balance",
				app: "treasury",
				read_at: null,
				completed_at: null,
				accounts: [],
			});
		});
		test("unknown registrations and missing provider support cannot trigger a request", async () => {
			expect(
				(await expectApiError(() => request({ app: "missing" }))).errorCode,
			).toBe("VALIDATION_ERROR");
			expect(
				(await expectApiError(() => latest({ app: "missing" }))).errorCode,
			).toBe("VALIDATION_ERROR");
			context.paymentRegistry = await payoutRegistry();
			expect((await expectApiError(() => request())).errorCode).toBe(
				"PAYMENT_CAPABILITY_UNSUPPORTED",
			);
			expect(balance).not.toHaveBeenCalled();
		});
		test("a missing acknowledgement is not a successful request", async () => {
			context.paymentRegistry = await payoutRegistry({
				async balance() {
					return { kind: "outcome_unknown" };
				},
			});
			expect(
				(await expectApiError(() => request({ app: "treasury" }))).errorCode,
			).toBe("PAYMENT_NETWORK_UNAVAILABLE");
		});
	},
);
