import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	setDefaultTimeout,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	claimStkSend,
	closeLiveAttempts,
	markStkAttemptOutcomeUnknown,
} from "@/core/payments/attempts/attempt-rounds";
import { processStkCallback } from "@/core/providers/daraja/process";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import { seedStkRound } from "@/test-support/stk-prompt-attempts";

const skip = integrationUnavailableReason();

const HOUR = 60 * 60_000;
const PHONE = "+254712345678";

const stkSuccess = (checkoutRequestId: string, phone = 254712345678) => ({
	Body: {
		stkCallback: {
			MerchantRequestID: `mr_${checkoutRequestId}`,
			CheckoutRequestID: checkoutRequestId,
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			CallbackMetadata: {
				Item: [
					{ Name: "Amount", Value: 100 },
					{ Name: "MpesaReceiptNumber", Value: "TJK1234ABC" },
					{ Name: "TransactionDate", Value: 20261105120000 },
					{ Name: "PhoneNumber", Value: phone },
				],
			},
		},
	},
});

describe.skipIf(skip !== null)(
	"a successful STK callback for a prompt Senly never recorded (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let customerId: string;
		const queued: Array<{ type: string; data: Record<string, unknown> }> = [];

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			queued.length = 0;
			customerId = (
				await kit.internalAdapter.createCustomer({
					email: `stk-unrecorded-${Date.now()}@example.com`,
					first_name: "Wanjiru",
				})
			).id;
		});

		const seedIntent = async (options: {
			status: PaymentIntentStatus;
			createdHoursAgo: number;
			amount?: number;
			phone?: string;
		}) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: options.amount ?? 10_000,
				currency: Currency.KES,
				phone_number: options.phone ?? PHONE,
				customer_id: customerId,
				provider: PaymentProviders.DARAJA,
			});
			const stores = {
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
			};
			const round = await seedStkRound(stores, intent.id);
			await claimStkSend(stores, intent.id, round, new Date());
			await markStkAttemptOutcomeUnknown(stores, intent, round);
			await kit.pool.query(
				`update payment_intents
				    set status = $2,
				        created_at = now() - make_interval(secs => $3),
				        updated_at = now() - make_interval(secs => $3),
				        completed_at = case when $4::text = 'SUCCEEDED' then now() end,
				        canceled_at = case when $4::text = 'CANCELED' then now() end
				  where id = $1`,
				[
					stripPrefix(intent.id),
					options.status,
					(options.createdHoursAgo * HOUR) / 1000,
					options.status,
				],
			);
			if (options.status !== PaymentIntentStatus.PROCESSING) {
				await closeLiveAttempts(stores, intent.id, "FAIL");
			}
			return intent.id;
		};

		// SAFETY: processStkCallback reads only internalAdapter, internalQueues.payment.add and options.version.
		const callbackContext = () => ({
			internalAdapter: kit.internalAdapter,
			internalQueues: {
				payment: {
					add: async (
						_name: string,
						job: { type: string; data: Record<string, unknown> },
					) => {
						queued.push(job);
						return {};
					},
				},
			} as unknown as InternalQueues,
			options: { version: DEFAULT_VERSION },
		});

		const settle = async (checkoutRequestId: string) => {
			const result = await processStkCallback(
				callbackContext() as never, // SAFETY: see callbackContext.

				stkSuccess(checkoutRequestId),
			);
			return {
				matched: result.matched,
				paymentIntentId: result.payment_intent_id,
				rejection: result.rejection,
				queued: queued.length,
			};
		};

		test("lists a PROCESSING payment of any age and FAILED or CANCELED payments created within the last 24 hours", async () => {
			const processingOld = await seedIntent({
				status: PaymentIntentStatus.PROCESSING,
				createdHoursAgo: 72,
			});
			const failedRecent = await seedIntent({
				status: PaymentIntentStatus.FAILED,
				createdHoursAgo: 23,
			});
			await seedIntent({
				status: PaymentIntentStatus.FAILED,
				createdHoursAgo: 25,
			});
			await seedIntent({
				status: PaymentIntentStatus.SUCCEEDED,
				createdHoursAgo: 1,
			});
			const canceledRecent = await seedIntent({
				status: PaymentIntentStatus.CANCELED,
				createdHoursAgo: 1,
			});
			await seedIntent({
				status: PaymentIntentStatus.CANCELED,
				createdHoursAgo: 25,
			});
			await seedIntent({
				status: PaymentIntentStatus.PROCESSING,
				createdHoursAgo: 1,
				phone: "+254700000001",
			});

			const found =
				await kit.internalAdapter.findPaymentIntentsAwaitingStkResult(
					["+254712345678", "254712345678", "0712345678", "712345678"],
					new Date(Date.now() - 24 * HOUR),
				);

			expect(found.map((intent) => intent.id).sort()).toEqual(
				[processingOld, failedRecent, canceledRecent].sort(),
			);
		});

		test("matches a FAILED payment created 23 hours ago and refuses one created 25 hours ago", async () => {
			const recent = await seedIntent({
				status: PaymentIntentStatus.FAILED,
				createdHoursAgo: 23,
			});
			expect(await settle("ws_CO_WITHIN")).toEqual({
				matched: true,
				paymentIntentId: recent,
				rejection: undefined,
				queued: 1,
			});

			await kit.reset();
			queued.length = 0;
			customerId = (
				await kit.internalAdapter.createCustomer({
					email: `stk-unrecorded-late-${Date.now()}@example.com`,
					first_name: "Wanjiru",
				})
			).id;
			await seedIntent({
				status: PaymentIntentStatus.FAILED,
				createdHoursAgo: 25,
			});
			expect(await settle("ws_CO_OUTSIDE")).toEqual({
				matched: false,
				paymentIntentId: undefined,
				rejection: "unknown_checkout_request",
				queued: 0,
			});
		});

		test("matches nothing when a PROCESSING and a FAILED payment share the phone and amount", async () => {
			await seedIntent({
				status: PaymentIntentStatus.PROCESSING,
				createdHoursAgo: 1,
			});
			await seedIntent({
				status: PaymentIntentStatus.FAILED,
				createdHoursAgo: 2,
			});

			expect(await settle("ws_CO_TWO")).toEqual({
				matched: false,
				paymentIntentId: undefined,
				rejection: "unknown_checkout_request",
				queued: 0,
			});
		});

		test("matches the one payment with the same phone and amount among payments that differ in either", async () => {
			await seedIntent({
				status: PaymentIntentStatus.PROCESSING,
				createdHoursAgo: 1,
				amount: 20_000,
			});
			await seedIntent({
				status: PaymentIntentStatus.PROCESSING,
				createdHoursAgo: 1,
				phone: "+254700000001",
			});
			const only = await seedIntent({
				status: PaymentIntentStatus.PROCESSING,
				createdHoursAgo: 1,
			});

			expect(await settle("ws_CO_ONE")).toEqual({
				matched: true,
				paymentIntentId: only,
				rejection: undefined,
				queued: 1,
			});
		});

		test("matches a FAILED payment when 501 newer CANCELED payments share its phone and amount", async () => {
			const owner = await seedIntent({
				status: PaymentIntentStatus.FAILED,
				createdHoursAgo: 2,
			});
			const canceled: string[] = [];
			for (let index = 0; index < 501; index += 1) {
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: 10_000,
					currency: Currency.KES,
					phone_number: PHONE,
					customer_id: customerId,
					provider: PaymentProviders.DARAJA,
				});
				canceled.push(stripPrefix(intent.id));
			}
			await kit.pool.query(
				`update payment_intents
				    set status = 'CANCELED',
				        created_at = now() - interval '1 hour',
				        canceled_at = now()
				  where id = any($1)`,
				[canceled],
			);

			expect(await settle("ws_CO_CAP")).toEqual({
				matched: true,
				paymentIntentId: owner,
				rejection: undefined,
				queued: 1,
			});
		});

		const seedOtherPayers = async (
			status: PaymentIntentStatus,
			createdHoursAgo: number,
		) => {
			const ids: string[] = [];
			for (let index = 0; index < 501; index += 1) {
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: 10_000,
					currency: Currency.KES,
					phone_number: "+254700000001",
					customer_id: customerId,
					provider: PaymentProviders.DARAJA,
				});
				ids.push(stripPrefix(intent.id));
			}
			await kit.pool.query(
				`update payment_intents
				    set status = $2,
				        created_at = now() - make_interval(secs => $3),
				        updated_at = now() - make_interval(secs => $3)
				  where id = any($1)`,
				[ids, status, (createdHoursAgo * HOUR) / 1000],
			);
		};

		test("matches a FAILED payment when 501 newer FAILED payments belong to other payers", async () => {
			await seedOtherPayers(PaymentIntentStatus.FAILED, 1);
			const owner = await seedIntent({
				status: PaymentIntentStatus.FAILED,
				createdHoursAgo: 2,
			});

			expect(await settle("ws_CO_FAILED_CROWD")).toEqual({
				matched: true,
				paymentIntentId: owner,
				rejection: undefined,
				queued: 1,
			});
		});

		test("matches a PROCESSING payment when 501 older PROCESSING payments belong to other payers", async () => {
			await seedOtherPayers(PaymentIntentStatus.PROCESSING, 3);
			const owner = await seedIntent({
				status: PaymentIntentStatus.PROCESSING,
				createdHoursAgo: 1,
			});

			expect(await settle("ws_CO_PROCESSING_CROWD")).toEqual({
				matched: true,
				paymentIntentId: owner,
				rejection: undefined,
				queued: 1,
			});
		});

		test.each(["+254712345678", "254712345678", "0712345678", "712345678"])(
			"matches a FAILED payment stored with the phone %s",
			async (phone) => {
				const owner = await seedIntent({
					status: PaymentIntentStatus.FAILED,
					createdHoursAgo: 1,
					phone,
				});

				expect(await settle(`ws_CO_SPELLING_${phone}`)).toEqual({
					matched: true,
					paymentIntentId: owner,
					rejection: undefined,
					queued: 1,
				});
			},
		);
	},
);
