import { BenefitGrantStatus, SubscriptionStatus } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { BaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import type { Where } from "@/core/types/db/adapter";
import type {
	DbCustomerMeterCreditBalance,
	DbCustomerMeterCreditRemainder,
} from "@/core/types/db/schema/db";
import { exactInteger } from "@/core/utils/exact-integer";

export const createMeterCreditsHelpers = (ctx: BaseHelpers) => {
	const {
		adapter,
		create,
		customerNow,
		findAll,
		findMany,
		findOne,
		increment,
		update,
	} = ctx;

	const lockMeterCreditBalance = async (
		customerId: string,
		meterId: string,
	): Promise<DbCustomerMeterCreditBalance | null> => {
		const scope: Where[] = [
			{ field: "customer_id", value: customerId },
			{ field: "meter_id", value: meterId },
		];
		const sequence = await increment(
			"customer_meter_credit_balances",
			scope,
			"sequence",
			1,
		);
		if (sequence === null) return null;
		const balance = await findOne("customer_meter_credit_balances", scope);
		if (!balance) return null;
		return { ...balance, sequence };
	};

	const lockOrOpenMeterCreditBalance = async (
		customerId: string,
		meterId: string,
	): Promise<DbCustomerMeterCreditBalance> => {
		const locked = await lockMeterCreditBalance(customerId, meterId);
		if (locked) return locked;
		const opened = await create("customer_meter_credit_balances", {
			customer_id: customerId,
			meter_id: meterId,
			available: 0,
			sequence: 1,
			updated_at: realClock.now(),
		});
		return { ...opened, sequence: 1 };
	};

	const findLiveMeterCreditRemainders = (
		customerId: string,
		meterIds: string[],
	) =>
		findAll("customer_meter_credit_remainders", [
			{ field: "customer_id", value: customerId },
			{ field: "meter_id", value: meterIds, operator: "in" },
			{ field: "remaining", value: 0, operator: "gt" },
		]);

	const meterCreditLiveAfter = (
		remainder: DbCustomerMeterCreditRemainder,
		at: Date,
	) =>
		remainder.expires_at === null ||
		at.getTime() < remainder.expires_at.getTime();

	const byMeterCreditSpendingOrder = (
		a: DbCustomerMeterCreditRemainder,
		b: DbCustomerMeterCreditRemainder,
	) => {
		if (a.expires_at === null || b.expires_at === null) {
			if (a.expires_at !== b.expires_at) return a.expires_at === null ? 1 : -1;
		} else if (a.expires_at.getTime() !== b.expires_at.getTime()) {
			return a.expires_at.getTime() - b.expires_at.getTime();
		}
		return (
			Number(a.balance_sequence) - Number(b.balance_sequence) ||
			a.customer_meter_credit_id.localeCompare(b.customer_meter_credit_id)
		);
	};

	const shiftMeterCreditBalance = async (
		lock: DbCustomerMeterCreditBalance,
		delta: number,
	): Promise<void> => {
		const available = exactInteger(
			exactInteger(lock.available) + exactInteger(delta),
		);
		if (available < 0) throw new Error("Insufficient meter credits");
		const updated = await update(
			"customer_meter_credit_balances",
			[{ field: "id", value: lock.id }],
			{ available, updated_at: realClock.now() },
		);
		if (!updated) throw new Error(`Meter credit balance ${lock.id} not found`);
		lock.available = available;
	};

	const findMeterCreditRemainder = async (creditId: string) => {
		const remainder = await findOne("customer_meter_credit_remainders", [
			{ field: "customer_meter_credit_id", value: creditId },
		]);
		if (!remainder) {
			throw new Error(`Meter credit ${creditId} has no remainder`);
		}
		return remainder;
	};

	const writeMeterCreditRemainder = async (
		remainder: DbCustomerMeterCreditRemainder,
		patch: { remaining: number; revoked?: number; restores?: number },
	): Promise<DbCustomerMeterCreditRemainder> => {
		const updated = await update(
			"customer_meter_credit_remainders",
			[{ field: "id", value: remainder.id }],
			{
				...patch,
				expiry_due_at: patch.remaining > 0 ? remainder.expires_at : null,
				updated_at: realClock.now(),
			},
		);
		if (!updated) {
			throw new Error(`Meter credit remainder ${remainder.id} not found`);
		}
		return updated;
	};

	const findMeterCreditAdjustment = (idempotencyKey: string) =>
		findOne("customer_meter_credit_adjustments", [
			{ field: "idempotency_key", value: idempotencyKey },
		]);

	const writeMeterCreditAdjustment = async (
		lock: DbCustomerMeterCreditBalance,
		remainder: DbCustomerMeterCreditRemainder,
		reason:
			| "benefit_grant_revoked"
			| "benefit_grant_restored"
			| "invoice_voided"
			| "credit_expired",
		amount: number,
		idempotencyKey: string,
	): Promise<void> => {
		await shiftMeterCreditBalance(lock, amount);
		await create("customer_meter_credit_adjustments", {
			customer_id: remainder.customer_id,
			meter_id: remainder.meter_id,
			customer_meter_credit_id: remainder.customer_meter_credit_id,
			amount,
			balance_sequence: Number(lock.sequence),
			reason,
			idempotency_key: idempotencyKey,
		});
	};

	const expireMeterCreditIfDue = async (
		lock: DbCustomerMeterCreditBalance,
		remainder: DbCustomerMeterCreditRemainder,
		at: Date,
	): Promise<{
		remainder: DbCustomerMeterCreditRemainder;
		expired: number;
	}> => {
		if (meterCreditLiveAfter(remainder, at) || remainder.remaining <= 0) {
			return { remainder, expired: 0 };
		}
		const take = remainder.remaining;
		await writeMeterCreditAdjustment(
			lock,
			remainder,
			"credit_expired",
			-take,
			`meter-credit-expire:${remainder.customer_meter_credit_id}:${Number(lock.sequence)}`,
		);
		return {
			remainder: await writeMeterCreditRemainder(remainder, { remaining: 0 }),
			expired: take,
		};
	};

	const meterCreditAwaitsRenewal = async (
		remainder: DbCustomerMeterCreditRemainder,
	): Promise<boolean> => {
		if (remainder.expires_at === null) return false;
		const unrenewed = (
			await findMany("subscriptions", [
				{ field: "customer_id", value: remainder.customer_id },
				{
					field: "status",
					value: [
						SubscriptionStatus.ACTIVE,
						SubscriptionStatus.PAST_DUE,
						SubscriptionStatus.UNPAID,
						SubscriptionStatus.PAUSED,
						SubscriptionStatus.CANCELED,
					],
					operator: "in",
				},
				{
					field: "current_period_end",
					value: remainder.expires_at,
					operator: "lt",
				},
			])
		).filter(
			(subscription) =>
				subscription.status !== SubscriptionStatus.CANCELED ||
				subscription.final_invoice_due_at !== null,
		);
		unrenewed.push(
			...(await findMany("subscriptions", [
				{ field: "customer_id", value: remainder.customer_id },
				{ field: "usage_invoice_due_at", value: null, operator: "ne" },
				{
					field: "usage_period_end",
					value: remainder.expires_at,
					operator: "lt",
				},
			])),
		);
		if (unrenewed.length === 0) return false;
		const [item] = await findMany(
			"subscription_items",
			[
				{
					field: "subscription_id",
					value: unrenewed.map((subscription) => subscription.id),
					operator: "in",
				},
				{ field: "meter_id", value: remainder.meter_id },
			],
			{ limit: 1 },
		);
		return item !== undefined;
	};

	const expireMeterCreditUnlessHeld = async (
		lock: DbCustomerMeterCreditBalance,
		remainder: DbCustomerMeterCreditRemainder,
		at: Date,
	): Promise<{
		remainder: DbCustomerMeterCreditRemainder;
		expired: number;
	}> => {
		if (
			meterCreditLiveAfter(remainder, at) ||
			remainder.remaining <= 0 ||
			(await meterCreditAwaitsRenewal(remainder))
		) {
			return { remainder, expired: 0 };
		}
		return expireMeterCreditIfDue(lock, remainder, at);
	};

	const restoreMeterCreditsForInvoice = async (invoiceId: string) => {
		const consumptions = await findAll("customer_meter_credit_consumptions", [
			{ field: "invoice_id", value: invoiceId },
		]);
		const byMeter = new Map<
			string,
			{ customerId: string; meterId: string; consumptionIds: string[] }
		>();
		for (const consumption of consumptions) {
			const key = `${consumption.customer_id}:${consumption.meter_id}`;
			let entry = byMeter.get(key);
			if (!entry) {
				entry = {
					customerId: consumption.customer_id,
					meterId: consumption.meter_id,
					consumptionIds: [],
				};
				byMeter.set(key, entry);
			}
			entry.consumptionIds.push(consumption.id);
		}
		const groups = [...byMeter.values()].sort(
			(a, b) =>
				a.meterId.localeCompare(b.meterId) ||
				a.customerId.localeCompare(b.customerId),
		);
		for (const group of groups) {
			const lock = await lockOrOpenMeterCreditBalance(
				group.customerId,
				group.meterId,
			);
			const allocations = await findAll("customer_meter_credit_allocations", [
				{
					field: "consumption_id",
					value: group.consumptionIds,
					operator: "in",
				},
			]);
			if (allocations.length === 0) continue;
			const amountByCredit = new Map<string, number>();
			for (const allocation of allocations) {
				amountByCredit.set(
					allocation.customer_meter_credit_id,
					exactInteger(
						(amountByCredit.get(allocation.customer_meter_credit_id) ?? 0) +
							allocation.amount,
					),
				);
			}
			const creditIds = [...amountByCredit.keys()].sort((a, b) =>
				a.localeCompare(b),
			);
			const credits = new Map(
				(
					await findMany("customer_meter_credits", [
						{ field: "id", value: creditIds, operator: "in" },
					])
				).map((credit) => [credit.id, credit]),
			);
			const remainders = new Map(
				(
					await findMany("customer_meter_credit_remainders", [
						{
							field: "customer_meter_credit_id",
							value: creditIds,
							operator: "in",
						},
					])
				).map((remainder) => [remainder.customer_meter_credit_id, remainder]),
			);
			const grantIds = [...credits.values()].flatMap((credit) =>
				credit.benefit_grant_id === null ? [] : [credit.benefit_grant_id],
			);
			const granted = new Set(
				grantIds.length === 0
					? []
					: (
							await findMany("benefit_grants", [
								{ field: "id", value: grantIds, operator: "in" },
								{ field: "status", value: BenefitGrantStatus.GRANTED },
							])
						).map((grant) => grant.id),
			);
			let at: Date | undefined;
			for (const creditId of creditIds) {
				const restoreAmount = amountByCredit.get(creditId)!;
				const credit = credits.get(creditId);
				let remainder = remainders.get(creditId);
				if (!credit || !remainder) {
					throw new Error(`Meter credit ${creditId} not found`);
				}
				const voidKey = `meter-credit-void:${invoiceId}:${creditId}`;
				if (!(await findMeterCreditAdjustment(voidKey))) {
					await writeMeterCreditAdjustment(
						lock,
						remainder,
						"invoice_voided",
						restoreAmount,
						voidKey,
					);
					remainder = await writeMeterCreditRemainder(remainder, {
						remaining: exactInteger(remainder.remaining + restoreAmount),
					});
				}
				const revokeKey = `meter-credit-revoke:${creditId}:void:${invoiceId}`;
				if (
					credit.benefit_grant_id !== null &&
					!granted.has(credit.benefit_grant_id) &&
					!(await findMeterCreditAdjustment(revokeKey))
				) {
					await writeMeterCreditAdjustment(
						lock,
						remainder,
						"benefit_grant_revoked",
						-restoreAmount,
						revokeKey,
					);
					remainder = await writeMeterCreditRemainder(remainder, {
						remaining: remainder.remaining - restoreAmount,
						revoked: exactInteger(remainder.revoked + restoreAmount),
					});
				}
				at ??= await customerNow(remainder.test_clock_id);
				await expireMeterCreditUnlessHeld(lock, remainder, at);
			}
		}
	};

	const consumeMeterCreditsForInvoice = async (
		customerId: string,
		meterId: string,
		invoiceId: string,
		requested: number,
		periodEnd: Date,
		keySuffix = "",
	): Promise<number> => {
		if (requested <= 0) return 0;
		const idempotencyKey = `meter-credit:${invoiceId}:${meterId}${keySuffix}`;
		const existing = await findOne("customer_meter_credit_consumptions", [
			{ field: "idempotency_key", value: idempotencyKey },
		]);
		if (existing) return existing.amount;

		const locked = await lockMeterCreditBalance(customerId, meterId);
		if (!locked) return 0;
		const eligible = (
			await findLiveMeterCreditRemainders(customerId, [meterId])
		)
			.filter((remainder) => meterCreditLiveAfter(remainder, periodEnd))
			.sort(byMeterCreditSpendingOrder);
		const draws: {
			remainder: DbCustomerMeterCreditRemainder;
			amount: number;
		}[] = [];
		let left = requested;
		for (const remainder of eligible) {
			if (left === 0) break;
			const amount = Math.min(remainder.remaining, left);
			draws.push({ remainder, amount });
			left -= amount;
		}
		const consumed = requested - left;
		if (consumed === 0) return 0;

		return runWithTransaction(
			adapter,
			async () => {
				await shiftMeterCreditBalance(locked, -consumed);
				const consumption = await create("customer_meter_credit_consumptions", {
					customer_id: customerId,
					meter_id: meterId,
					invoice_id: invoiceId,
					amount: consumed,
					balance_sequence: Number(locked.sequence),
					idempotency_key: idempotencyKey,
				});
				for (const { remainder, amount } of draws) {
					await create("customer_meter_credit_allocations", {
						consumption_id: consumption.id,
						customer_meter_credit_id: remainder.customer_meter_credit_id,
						customer_id: remainder.customer_id,
						meter_id: remainder.meter_id,
						amount,
					});
					await writeMeterCreditRemainder(remainder, {
						remaining: remainder.remaining - amount,
					});
				}
				return consumed;
			},
			{ requireTransaction: true },
		);
	};

	return {
		consumeMeterCreditsForInvoice,
		expireMeterCreditUnlessHeld,
		findLiveMeterCreditRemainders,
		findMeterCreditAdjustment,
		findMeterCreditRemainder,
		lockOrOpenMeterCreditBalance,
		meterCreditLiveAfter,
		restoreMeterCreditsForInvoice,
		shiftMeterCreditBalance,
		writeMeterCreditAdjustment,
		writeMeterCreditRemainder,
	};
};

export type MeterCreditsHelpers = ReturnType<typeof createMeterCreditsHelpers>;
