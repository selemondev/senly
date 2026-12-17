import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { InternalAdapter } from "@/core/types/context";

type MeterCreditsMethodKeys =
	| "findMeterCreditBalances"
	| "findMeterCreditsByGrants"
	| "consumeMeterCredits"
	| "restoreMeterCreditsForGrant"
	| "revokeMeterCreditsForGrant"
	| "insertCustomerMeterCredit"
	| "findMeterCreditsDueForExpiry"
	| "expireMeterCredit";

export const createMeterCreditsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, MeterCreditsMethodKeys> => {
	const {
		adapter,
		consumeMeterCreditsForInvoice,
		create,
		customerNow,
		expireMeterCreditUnlessHeld,
		findAll,
		findLiveMeterCreditRemainders,
		findMany,
		findMeterCreditAdjustment,
		findMeterCreditRemainder,
		findOne,
		liveMeterCredits,
		lockOrOpenMeterCreditBalance,
		meterCreditLiveAfter,
		shiftMeterCreditBalance,
		writeMeterCreditAdjustment,
		writeMeterCreditRemainder,
	} = ctx;

	return {
		findMeterCreditBalances: async (customerId, meterIds, at) => {
			if (meterIds.length === 0) return [];
			const ids = [...new Set(meterIds.map(stripPrefix))];
			const available = new Map(ids.map((id) => [id, 0]));
			for (const remainder of await findLiveMeterCreditRemainders(
				customerId,
				ids,
			)) {
				if (!meterCreditLiveAfter(remainder, at)) continue;
				available.set(
					remainder.meter_id,
					(available.get(remainder.meter_id) ?? 0) + remainder.remaining,
				);
			}
			const meters = new Map(
				(
					await findMany(
						"meters",
						[{ field: "id", value: ids, operator: "in" }],
						{ limit: ids.length },
					)
				).map((meter) => [meter.id, meter]),
			);
			const balances: { meter_id: string; available: number }[] = [];
			const live = liveMeterCredits(customerId);
			for (const [meterId, units] of available) {
				const meter = meters.get(meterId);
				balances.push({
					meter_id: addPrefix("meters", meterId),
					available: meter ? await live(meter, units) : units,
				});
			}
			return balances;
		},

		findMeterCreditsByGrants: async (benefitGrantIds, at) => {
			if (benefitGrantIds.length === 0) return [];
			const credits = await findAll("customer_meter_credits", [
				{
					field: "benefit_grant_id",
					value: benefitGrantIds.map(stripPrefix),
					operator: "in",
				},
			]);
			if (credits.length === 0) return [];
			const remainders = new Map(
				(
					await findAll("customer_meter_credit_remainders", [
						{
							field: "customer_meter_credit_id",
							value: credits.map((credit) => credit.id),
							operator: "in",
						},
					])
				).map((remainder) => [remainder.customer_meter_credit_id, remainder]),
			);
			return credits.flatMap((credit) => {
				const remainder = remainders.get(credit.id);
				if (credit.benefit_grant_id === null || !remainder) return [];
				return [
					{
						grant_id: addPrefix("benefit_grants", credit.benefit_grant_id),
						meter_id: addPrefix("meters", credit.meter_id),
						remaining: meterCreditLiveAfter(remainder, at)
							? remainder.remaining
							: 0,
						expires_at: credit.expires_at,
					},
				];
			});
		},

		consumeMeterCredits: async (
			customerId,
			meterId,
			invoiceId,
			requested,
			periodEnd,
		) => {
			return runWithTransaction(adapter, () =>
				consumeMeterCreditsForInvoice(
					customerId,
					meterId,
					invoiceId,
					requested,
					periodEnd,
				),
			);
		},

		restoreMeterCreditsForGrant: async (benefitGrantId) =>
			runWithTransaction(adapter, async () => {
				const credit = await findOne("customer_meter_credits", [
					{ field: "benefit_grant_id", value: stripPrefix(benefitGrantId) },
				]);
				if (!credit) return null;
				const lock = await lockOrOpenMeterCreditBalance(
					credit.customer_id,
					credit.meter_id,
				);
				const remainder = await findMeterCreditRemainder(credit.id);
				const idempotencyKey = `meter-credit-restore:${credit.id}:${remainder.restores}`;
				const existing = await findMeterCreditAdjustment(idempotencyKey);
				if (existing) return existing.amount;
				const give = remainder.revoked;
				if (give === 0) return 0;
				await writeMeterCreditAdjustment(
					lock,
					remainder,
					"benefit_grant_restored",
					give,
					idempotencyKey,
				);
				await expireMeterCreditUnlessHeld(
					lock,
					await writeMeterCreditRemainder(remainder, {
						remaining: remainder.remaining + give,
						revoked: 0,
						restores: remainder.restores + 1,
					}),
					await customerNow(remainder.test_clock_id),
				);
				return give;
			}),

		revokeMeterCreditsForGrant: async (benefitGrantId) =>
			runWithTransaction(adapter, async () => {
				const credit = await findOne("customer_meter_credits", [
					{ field: "benefit_grant_id", value: stripPrefix(benefitGrantId) },
				]);
				if (!credit) return 0;
				const lock = await lockOrOpenMeterCreditBalance(
					credit.customer_id,
					credit.meter_id,
				);
				const found = await findMeterCreditRemainder(credit.id);
				const { remainder } = await expireMeterCreditUnlessHeld(
					lock,
					found,
					await customerNow(found.test_clock_id),
				);
				const idempotencyKey = `meter-credit-revoke:${credit.id}:${remainder.restores}`;
				const existing = await findMeterCreditAdjustment(idempotencyKey);
				if (existing) return existing.amount;
				const take = remainder.remaining;
				if (take === 0) return 0;
				await writeMeterCreditAdjustment(
					lock,
					remainder,
					"benefit_grant_revoked",
					-take,
					idempotencyKey,
				);
				await writeMeterCreditRemainder(remainder, {
					remaining: 0,
					revoked: remainder.revoked + take,
				});
				return -take;
			}),

		insertCustomerMeterCredit: async (input) => {
			const customer = await findOne("customers", [
				{ field: "id", value: input.customer_id },
			]);
			if (!customer) throw new Error(`Customer ${input.customer_id} not found`);
			const expiresAt = input.expires_in_days
				? new Date(
						(await customerNow(customer.test_clock_id)).getTime() +
							input.expires_in_days * 86_400_000,
					)
				: null;
			for (let attempt = 0; attempt < 5; attempt++) {
				try {
					return await runWithTransaction(
						adapter,
						async () => {
							const balance = await lockOrOpenMeterCreditBalance(
								input.customer_id,
								input.meter_id,
							);
							const result = await create("customer_meter_credits", {
								customer_id: input.customer_id,
								meter_id: input.meter_id,
								amount: input.amount,
								balance_sequence: Number(balance.sequence),
								benefit_grant_id: input.benefit_grant_id ?? null,
								description: input.description ?? null,
								expires_at: expiresAt,
							});
							await create("customer_meter_credit_remainders", {
								customer_meter_credit_id: result.id,
								customer_id: result.customer_id,
								meter_id: result.meter_id,
								test_clock_id: customer.test_clock_id,
								remaining: input.amount,
								revoked: 0,
								restores: 0,
								balance_sequence: Number(balance.sequence),
								expires_at: expiresAt,
								expiry_due_at: input.amount > 0 ? expiresAt : null,
								updated_at: realClock.now(),
							});
							await shiftMeterCreditBalance(balance, input.amount);
							return { id: addPrefix("customer_meter_credits", result.id) };
						},
						{ nested: "savepoint", requireTransaction: true },
					);
				} catch (error) {
					if (!isUniqueConstraintViolation(error) || attempt === 4) throw error;
				}
			}
			throw new Error("Meter credit grant retry exhausted");
		},

		findMeterCreditsDueForExpiry: async (before, limit, after) =>
			(
				await findMany(
					"customer_meter_credit_remainders",
					[
						{ field: "test_clock_id", value: null },
						{ field: "expiry_due_at", value: before, operator: "lte" },
						...(after
							? [
									{
										field: "expiry_due_at",
										value: after.expiry_due_at,
										operator: "gte",
									} as const,
									{
										field: "expiry_due_at",
										value: after.expiry_due_at,
										operator: "gt",
										connector: "OR",
									} as const,
									{
										field: "id",
										value: after.id,
										operator: "gt",
										connector: "OR",
									} as const,
								]
							: []),
					],
					{ limit, sortBy: { field: "expiry_due_at", direction: "asc" } },
				)
			).flatMap((remainder) =>
				remainder.expiry_due_at === null
					? []
					: [
							{
								credit_id: addPrefix(
									"customer_meter_credits",
									remainder.customer_meter_credit_id,
								),
								expiry_due_at: remainder.expiry_due_at,
								id: remainder.id,
							},
						],
			),

		expireMeterCredit: async (creditId) =>
			runWithTransaction(adapter, async () => {
				const found = await findOne("customer_meter_credit_remainders", [
					{ field: "customer_meter_credit_id", value: stripPrefix(creditId) },
				]);
				if (!found) return null;
				await findMany(
					"customers",
					[{ field: "id", value: found.customer_id }],
					{ limit: 1, lock: "update" },
				);
				const lock = await lockOrOpenMeterCreditBalance(
					found.customer_id,
					found.meter_id,
				);
				const remainder = await findMeterCreditRemainder(
					found.customer_meter_credit_id,
				);
				const { expired } = await expireMeterCreditUnlessHeld(
					lock,
					remainder,
					await customerNow(remainder.test_clock_id),
				);
				return {
					customer_id: addPrefix("customers", remainder.customer_id),
					expired,
				};
			}),
	};
};
