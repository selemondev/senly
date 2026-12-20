import { setDefaultTimeout } from "bun:test";

import { CollectionMethod, UsageAggregation } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { expireDueMeterCredits } from "@/core/queue/workers/meter-credits";
import { meterCreateSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"meter credit balances check (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext>({
				options: { version: DEFAULT_VERSION },
				version: DEFAULT_VERSION,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seed = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `meter-credit-${Date.now()}-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const meter = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Calls ${seq}`,
					slug: `calls_${Date.now()}_${seq}`,
					event_name: `call.${seq}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
			return {
				customerId: stripPrefix(customer.id),
				meterId: stripPrefix(meter.id),
			};
		};

		const grant = async (
			customerId: string,
			meterId: string,
			amount: number,
			expiresInDays: number | null,
		) =>
			stripPrefix(
				(
					await kit.internalAdapter.insertCustomerMeterCredit({
						customer_id: customerId,
						meter_id: meterId,
						amount,
						expires_in_days: expiresInDays,
					})
				).id,
			);

		const useCredits = async (
			customerId: string,
			meterId: string,
			units: number,
		) => {
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await kit.internalAdapter.consumeMeterCredits(
				customerId,
				meterId,
				stripPrefix(invoice.id),
				units,
				new Date(),
			);
		};

		const expireNow = async (creditId: string) => {
			await kit.unguardedQuery(
				["customer_meter_credits"],
				"update customer_meter_credits set expires_at = now() - interval '1 hour' where id = $1",
				[creditId],
			);
			await kit.pool.query(
				"update customer_meter_credit_remainders set expires_at = now() - interval '1 hour', expiry_due_at = case when remaining > 0 then now() - interval '1 hour' else null end where customer_meter_credit_id = $1",
				[creditId],
			);
			await expireDueMeterCredits(
				context,
				kit.internalAdapter,
				kit.adapter,
				100,
			);
		};

		const setAvailable = (customerId: string, meterId: string, value: number) =>
			kit.unguardedQuery(
				["customer_meter_credit_balances"],
				"update customer_meter_credit_balances set available = $3 where customer_id = $1 and meter_id = $2",
				[customerId, meterId, value],
			);

		const meterFindings = async () =>
			(await checkLedgerConservation(kit.adapter)).filter(
				(violation) => violation.invariant === "I18_METER_CREDITS_MATCH_GRANTS",
			);

		test("a hand-edited meter credit total is reported once with both amounts, and clears when they match again", async () => {
			const { customerId, meterId } = await seed();
			await grant(customerId, meterId, 100, null);
			await useCredits(customerId, meterId, 30);

			await setAvailable(customerId, meterId, 90);
			expect(await meterFindings()).toEqual([
				expect.objectContaining({
					severity: "CRITICAL",
					evidence: { customerId, meterId, available: 90, remaining: 70 },
				}),
			]);

			await setAvailable(customerId, meterId, 70);
			expect(await meterFindings()).toEqual([]);
		});

		test("partly used and expired grants keep the total in step", async () => {
			const { customerId, meterId } = await seed();
			await grant(customerId, meterId, 100, null);
			const expiring = await grant(customerId, meterId, 50, 2);
			await useCredits(customerId, meterId, 70);
			await expireNow(expiring);

			const { rows } = await kit.pool.query<{ remaining: string }>(
				"select remaining from customer_meter_credit_remainders where customer_meter_credit_id = $1",
				[expiring],
			);
			expect(Number(rows[0]?.remaining)).toBe(0);
			expect(await meterFindings()).toEqual([]);
		});
	},
);
