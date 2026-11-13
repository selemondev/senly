import { Currency, PaymentProviders, TransactionStatus } from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { stripPrefix } from "@/core/db/utils";
import type { NormalizedTransactionState } from "@/core/payments/provider-registry";
import { handlePaymentStatusPoll } from "@/core/queue/workers/worker";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { InternalQueues } from "@/core/types/queues.interface";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const paymentRegistry = createTestPaymentRegistry();

const pending = (reference: string): NormalizedTransactionState => ({
	status: null,
	providerReference: reference,
	amount: null,
	raw: { ResponseCode: "0", ResultCode: "4999" },
});

describe.skipIf(integrationUnavailableReason() !== null)(
	"status poll bookkeeping (real Postgres)",
	{ timeout: 120_000 },
	() => {
		let kit: TestDatabase;
		let customerId: string;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			customerId = (
				await kit.internalAdapter.createCustomer({
					email: `poll-checked-${Date.now()}@example.com`,
					first_name: "Njeri",
				})
			).id;
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		const seedIntent = async (
			reference: string,
			{
				status = "PROCESSING",
				ageMinutes = 20,
				canceledMinutesAgo,
				cancellationReason,
			}: {
				status?: string;
				ageMinutes?: number;
				canceledMinutesAgo?: number;
				cancellationReason?: string;
			} = {},
		) => {
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: "+254700000000",
				customer_id: customerId,
				provider: PaymentProviders.DARAJA,
			});
			const id = stripPrefix(intent.id);
			await kit.pool.query(
				`update payment_intents
				    set status = $2::payment_intent_status,
				        provider_transaction_id = $3,
				        canceled_at = case when $2::text = 'CANCELED'
				          then date_trunc('milliseconds', now() - ($5 || ' minutes')::interval) end,
				        metadata = $6::jsonb,
				        updated_at = date_trunc('milliseconds', now() - ($4 || ' minutes')::interval)
				  where id = $1`,
				[
					id,
					status,
					reference,
					String(ageMinutes),
					String(canceledMinutesAgo ?? 0),
					JSON.stringify(
						cancellationReason
							? { cancellation_reason: cancellationReason }
							: {},
					),
				],
			);
			return id;
		};

		const row = async (id: string) =>
			(
				await kit.pool.query<{
					status_checked_at: Date | null;
					updated_at: string;
					status: string;
				}>(
					"select status_checked_at, updated_at::text as updated_at, status from payment_intents where id = $1",
					[id],
				)
			).rows[0]!;

		const stubProvider = (
			answer: (reference: string) => Promise<NormalizedTransactionState>,
		) => {
			const queried: string[] = [];
			// SAFETY: the poll reads only queryStatus from the resolved provider.
			vi.spyOn(paymentRegistry, "resolve").mockReturnValue({
				...paymentRegistry.get("DARAJA"),
				queryStatus: async ({
					providerTransactionId,
				}: {
					providerTransactionId: string;
				}) => {
					queried.push(providerTransactionId);
					return answer(providerTransactionId);
				},
			} as never);
			return queried;
		};

		const poll = (
			internalAdapter: InternalAdapter = kit.internalAdapter,
			limit = 100,
		) =>
			handlePaymentStatusPoll(
				internalAdapter,
				// SAFETY: a pending answer enqueues nothing, so the queues are never read.
				{} as InternalQueues,
				{
					paymentRegistry,
					staleBefore: new Date(Date.now() - 5 * 60_000),
					limit,
					onError: () => {},
				},
			);

		test("intents whose status query throws are marked as checked, so they cannot hold every slot", async () => {
			const oldest = await seedIntent("ws_CO_oldest", { ageMinutes: 30 });
			const middle = await seedIntent("ws_CO_middle", { ageMinutes: 25 });
			const newest = await seedIntent("ws_CO_newest", { ageMinutes: 20 });
			const queried = stubProvider(async () => {
				throw new Error("Daraja is unreachable");
			});

			const first = await poll(kit.internalAdapter, 2);
			const afterFirst = [
				(await row(oldest)).status_checked_at !== null,
				(await row(middle)).status_checked_at !== null,
				(await row(newest)).status_checked_at !== null,
			];
			queried.length = 0;
			const second = await poll(kit.internalAdapter, 2);

			expect({
				firstErrored: first.errored,
				afterFirst,
				secondPoll: queried,
				secondCandidates: second.candidates,
			}).toEqual({
				firstErrored: 2,
				afterFirst: [true, true, false],
				secondPoll: ["ws_CO_newest"],
				secondCandidates: 1,
			});
		});

		test("an intent that left PROCESSING while its status was queried is not marked as checked", async () => {
			const settled = await seedIntent("ws_CO_settled");
			stubProvider(async (reference) => {
				await kit.pool.query(
					"update payment_intents set status = 'FAILED' where id = $1",
					[settled],
				);
				return pending(reference);
			});

			await poll();

			expect(await row(settled)).toMatchObject({
				status: "FAILED",
				status_checked_at: null,
			});
		});

		test("polling keeps the updated_at the API shows, on the compiled schema the app runs", async () => {
			const id = await seedIntent("ws_CO_quiet", { ageMinutes: 45 });
			const before = await row(id);
			stubProvider(async (reference) => pending(reference));
			const options = { version: "2026-08-27" } as unknown as SenlyOptions;
			const compiled = createInternalAdapter(
				drizzleAdapter(
					await createPostgresRuntime(kit.pool, {
						portableSchema: senlySchema,
					}),
				)(options) as DBAdapter<SenlyOptions>,
			);

			await poll(compiled);

			const after = await row(id);
			expect({
				updatedAt: after.updated_at,
				checked: after.status_checked_at !== null,
			}).toEqual({ updatedAt: before.updated_at, checked: true });
		});

		test("a prompt canceled as superseded in the last 24 hours is polled; other canceled intents are not", async () => {
			const recent = await seedIntent("ws_CO_superseded", {
				status: "CANCELED",
				canceledMinutesAgo: 60,
				cancellationReason: "payment_superseded",
			});
			await seedIntent("ws_CO_voided", {
				status: "CANCELED",
				canceledMinutesAgo: 60,
				cancellationReason: "invoice_voided",
			});
			await seedIntent("ws_CO_old", {
				status: "CANCELED",
				canceledMinutesAgo: 25 * 60,
				cancellationReason: "payment_superseded",
			});
			const queried = stubProvider(async (reference) => pending(reference));

			await poll();

			expect({
				queried,
				checked: (await row(recent)).status_checked_at !== null,
			}).toEqual({ queried: ["ws_CO_superseded"], checked: true });
		});

		test("a failure answer for a canceled intent queues nothing and still marks it checked", async () => {
			const canceled = await seedIntent("ws_CO_declined", {
				status: "CANCELED",
				canceledMinutesAgo: 30,
				cancellationReason: "payment_superseded",
			});
			stubProvider(async (reference) => ({
				status: TransactionStatus.FAILED,
				providerReference: reference,
				amount: null,
				raw: { ResponseCode: "0", ResultCode: "1032" },
			}));

			const outcome = await poll();

			expect({
				errored: outcome.errored,
				checked: (await row(canceled)).status_checked_at !== null,
			}).toEqual({ errored: 0, checked: true });
		});
	},
);
