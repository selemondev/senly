import { ApiError } from "@senly/errors";
import { benefitFulfillmentLifecycle } from "@senly/machines/benefit_fulfillment/benefit_fulfillment.transition.machine";
import { benefitGrantLifecycle } from "@senly/machines/benefit_grant/benefit_grant.transition.machine";
import {
	BenefitFulfillmentStatus,
	BenefitGrantStatus,
	BenefitType,
	EventsEnum,
	LicenseKeyStatus,
	RefundStatus,
} from "@senly/shared";
import * as z from "zod";

import { emitEvent } from "@/core/api/utils/emit-events";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { emitBenefitFulfillmentEvent } from "@/core/benefits/fulfillment-events";
import { queueAfterTransactionHook, runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { dispatchPluginLifecycleHook } from "@/core/plugins/runtime";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import type { BenefitGrantResponse, BenefitResponse } from "@/core/schemas";
import { billingSmsEnabled, enqueueBillingSms } from "@/core/sms/billing";
import { ENTITLED_SUBSCRIPTION_STATUSES } from "@/core/subscriptions/lifecycle";
import type { PaymentContext } from "@/core/types/context";

import {
	REVOCABLE_GRANTED_GRANT_STATUSES,
	REVOCABLE_PENDING_GRANT_STATUSES,
} from "./grant-statuses";
import {
	DEFAULT_LICENSE_KEY_PREFIX,
	generateLicenseKey,
	maskLicenseKey,
} from "./license-key";
import {
	BENEFIT_PORTAL_EMAIL_LINK_TTL_SECONDS,
	issueBenefitPortalLink,
} from "./portal-session";
import {
	planSeatBenefits,
	type SeatBenefitGrant,
	type SeatBenefitSeat,
} from "./seat-benefits";
import { emitCustomerStateChanged } from "./state-changed";

type GrantContext = PaymentContext & {
	requestId?: string;
	strictBenefitWrites?: boolean;
};

type GrantPurchaseInput = {
	customerId: string;
	productIds?: string[];
	benefitIds?: string[];
	subscriptionId?: string | null;
	paymentIntentId?: string | null;
	subscriptionSeatId?: string | null;
	manual?: { expiresAt: Date | null };
};

type RevokeScopeInput = {
	customerId: string;
	subscriptionId: string;
	meterCredits?: "keep" | "only";
};

const REGRANTABLE_GRANT_STATUSES = benefitGrantLifecycle.sources({
	type: "REGRANT",
});
const RETRYABLE_GRANT_STATUSES = benefitGrantLifecycle.sources({
	type: "RETRY",
});
const GRANTABLE_GRANT_STATUSES = benefitGrantLifecycle.sources({
	type: "GRANT_SUCCEEDED",
});
const FAILABLE_GRANT_STATUSES = benefitGrantLifecycle.sources({
	type: "GRANT_FAILED",
});
const REDELIVERABLE_FULFILLMENT_STATUSES = benefitFulfillmentLifecycle.sources({
	type: "REDELIVER",
});

const MANUAL_REVOCATION_FULFILLMENT_STATUSES =
	benefitFulfillmentLifecycle.sources({ type: "REQUIRE_MANUAL_REVOCATION" });

const purchaseStillEntitles = async (
	ctx: GrantContext,
	input: GrantPurchaseInput,
	customerId: string,
): Promise<boolean> => {
	if (input.subscriptionId) {
		const status = await ctx.internalAdapter.lockSubscription(
			input.subscriptionId,
		);
		return status !== null && ENTITLED_SUBSCRIPTION_STATUSES.has(status);
	}
	if (!input.paymentIntentId) return true;
	await ctx.internalAdapter.lockCustomer(customerId);
	await ctx.internalAdapter.lockPaymentIntent(input.paymentIntentId);
	const intent = await ctx.internalAdapter.findPaymentIntentById(
		input.paymentIntentId,
	);
	if (!intent) return true;
	const refunded = await ctx.internalAdapter.sumRefundAmountByPaymentIntent(
		input.paymentIntentId,
		[RefundStatus.SUCCEEDED],
	);
	return refunded < intent.amount;
};

const isUniqueViolation = (cause: unknown): boolean =>
	isUniqueConstraintViolation(cause);

const creditsGrantPropertiesSchema = z.object({
	meter_slug: z.string().min(1),
	units: z.number(),
});

const fulfillmentProvider = (
	ctx: GrantContext,
	type: BenefitResponse["type"],
) => {
	switch (type) {
		case BenefitType.DISCORD:
			return ctx.plugins?.some((plugin) => plugin.id === "discord")
				? type
				: null;
		case BenefitType.SLACK_CONNECT:
			return ctx.plugins?.some((plugin) => plugin.id === "slack") ? type : null;
		case BenefitType.GITHUB_REPOSITORY:
			return ctx.plugins?.some((plugin) => plugin.id === "github")
				? type
				: null;
		default:
			return null;
	}
};

const runGrantAction = async (
	ctx: GrantContext,
	benefit: BenefitResponse,
	grant: BenefitGrantResponse,
): Promise<void> => {
	const properties = grant.properties ?? {};

	switch (benefit.type) {
		case BenefitType.CREDITS: {
			if (
				(await ctx.internalAdapter.restoreMeterCreditsForGrant(grant.id)) !==
				null
			) {
				return;
			}
			const parsedCredits = creditsGrantPropertiesSchema.safeParse(properties);
			if (!parsedCredits.success) {
				throw new ApiError(
					`Credits benefit ${benefit.id} is missing meter_slug/units`,
					"BENEFIT_GRANT_INVALID_PROPERTIES",
					400,
				);
			}
			const { meter_slug: meterSlug, units } = parsedCredits.data;
			const meter = await ctx.internalAdapter.findMeterBySlug(meterSlug);
			if (!meter) {
				throw new ApiError(
					`Meter '${meterSlug}' for credits benefit ${benefit.id} not found`,
					"BENEFIT_GRANT_METER_NOT_FOUND",
					404,
				);
			}
			const parsedExpiresDays = z.number().safeParse(properties.expires_days);
			await ctx.internalAdapter.insertCustomerMeterCredit({
				customer_id: grant.customer_id,
				meter_id: meter.id,
				amount: units,
				benefit_grant_id: grant.id,
				description: `Credits from benefit ${benefit.slug}`,
				expires_in_days: parsedExpiresDays.success
					? parsedExpiresDays.data
					: null,
			});
			return;
		}
		case BenefitType.LICENSE_KEYS: {
			const parsedExpiresDays = z.number().safeParse(properties.expires_days);
			const expiresDays = parsedExpiresDays.success
				? parsedExpiresDays.data
				: undefined;
			const expiresAt = expiresDays
				? new Date(now().getTime() + expiresDays * 24 * 60 * 60 * 1000)
				: null;
			const issued = await ctx.internalAdapter.findLicenseKeysByGrant(grant.id);
			const newest = issued.reduce<(typeof issued)[number] | null>(
				(latest, key) =>
					latest &&
					(latest.created_at > key.created_at ||
						(latest.created_at === key.created_at && latest.id > key.id))
						? latest
						: key,
				null,
			);
			if (newest && newest.status !== LicenseKeyStatus.REVOKED) return;
			if (newest) {
				const reactivated =
					await ctx.internalAdapter.reactivateLicenseKeyRevokedByGrant(
						newest.id,
					);
				if (reactivated) {
					if (expiresAt) {
						await ctx.internalAdapter.updateLicenseKey(newest.id, {
							expires_at: Math.floor(expiresAt.getTime() / 1000),
						});
					}
					return;
				}
			}
			const parsedPrefix = z.string().safeParse(properties.prefix);
			const prefix = parsedPrefix.success
				? parsedPrefix.data
				: DEFAULT_LICENSE_KEY_PREFIX;
			const parsedLimitActivations = z
				.number()
				.safeParse(properties.limit_activations);
			const limitActivations = parsedLimitActivations.success
				? parsedLimitActivations.data
				: null;
			const parsedLimitUsage = z.number().safeParse(properties.limit_usage);
			const limitUsage = parsedLimitUsage.success
				? parsedLimitUsage.data
				: null;
			const key = generateLicenseKey(prefix);
			await ctx.internalAdapter.createLicenseKey({
				benefit_grant_id: grant.id,
				customer_id: grant.customer_id,
				key,
				display_key: maskLicenseKey(key),
				limit_activations: limitActivations,
				limit_usage: limitUsage,
				expires_at: expiresAt,
			});
			return;
		}
		default:
			return;
	}
};

const resetGrantToPending = async (
	ctx: GrantContext,
	grant: BenefitGrantResponse,
): Promise<BenefitGrantResponse | null> => {
	if (grant.status === BenefitGrantStatus.PENDING) return grant;

	if (grant.status === BenefitGrantStatus.REVOKED) {
		return ctx.internalAdapter.updateBenefitGrantStatusIfCurrent(
			grant.id,
			REGRANTABLE_GRANT_STATUSES,
			{ status: BenefitGrantStatus.PENDING, revoked_at: null, error: null },
		);
	}

	if (grant.status === BenefitGrantStatus.FAILED) {
		return ctx.internalAdapter.updateBenefitGrantStatusIfCurrent(
			grant.id,
			RETRYABLE_GRANT_STATUSES,
			{ status: BenefitGrantStatus.PENDING, error: null },
		);
	}

	return null;
};

const findOrCreatePendingGrant = async (
	ctx: GrantContext,
	benefit: BenefitResponse,
	input: GrantPurchaseInput,
): Promise<BenefitGrantResponse | null> => {
	const subscriptionId = input.subscriptionId ?? null;
	const seatId = input.subscriptionSeatId ?? null;
	const findExisting = () =>
		seatId
			? ctx.internalAdapter.findSeatBenefitGrant(benefit.id, seatId)
			: ctx.internalAdapter.findBenefitGrantByScope(
					benefit.id,
					input.customerId,
					subscriptionId,
					input.paymentIntentId ?? null,
				);
	const existing = await findExisting();

	if (existing) {
		if (existing.status === BenefitGrantStatus.GRANTED) return null;
		return resetGrantToPending(ctx, existing);
	}

	try {
		return await ctx.internalAdapter.createBenefitGrant({
			benefit_id: benefit.id,
			customer_id: input.customerId,
			subscription_id: subscriptionId,
			payment_intent_id: input.paymentIntentId ?? null,
			subscription_seat_id: seatId,
			properties: benefit.properties ?? {},
		});
	} catch (error) {
		if (isUniqueViolation(error)) {
			const raced = await findExisting();
			if (raced) {
				return raced.status === BenefitGrantStatus.GRANTED
					? null
					: resetGrantToPending(ctx, raced);
			}
		}
		throw error;
	}
};

const revokePendingGrant = (
	ctx: GrantContext,
	grant: BenefitGrantResponse,
): Promise<BenefitGrantResponse | null> =>
	ctx.internalAdapter.updateBenefitGrantStatusIfCurrent(
		grant.id,
		REVOCABLE_PENDING_GRANT_STATUSES,
		{ status: BenefitGrantStatus.REVOKED, revoked_at: now() },
	);

const fireBenefitGrantedHook = async (
	ctx: GrantContext,
	benefit: BenefitResponse,
	grant: BenefitGrantResponse,
) => {
	emitEvent(ctx, {
		type: EventsEnum.BENEFIT_GRANT_GRANTED,
		data: {
			benefit_grant: grant,
			benefit: { id: benefit.id, type: benefit.type, slug: benefit.slug },
		},
	});
	await dispatchPluginLifecycleHook(ctx.plugins, "onBenefitGranted", {
		benefitGrantId: grant.id,
		benefitId: benefit.id,
		customerId: grant.customer_id,
		benefitType: benefit.type,
		subscriptionId: grant.subscription_id,
	});
};

// Best effort: email delivery must never fail the grant.
const enqueueBenefitsReady = async (
	ctx: GrantContext,
	customerId: string,
	grantId: string,
): Promise<void> => {
	const queues = ctx.internalQueues;
	const sms = billingSmsEnabled(ctx, "benefitsReady");
	if (!queues || (!queues.email && !sms) || !ctx.secret || !ctx.baseURL) return;

	const customer = await ctx.internalAdapter.findCustomerById(customerId);
	if (!customer || (!customer.email && !(sms && customer.phone_number))) return;

	const { url: portalLink } = await issueBenefitPortalLink(
		ctx,
		customerId,
		BENEFIT_PORTAL_EMAIL_LINK_TTL_SECONDS,
	);

	const notice = {
		type: "benefits.ready" as const,
		customer_id: customerId,
		data: { portal_link: portalLink },
	};
	await Promise.all([
		customer.email && enqueueEmail(queues, { ...notice, to: customer.email }),
		sms && enqueueBillingSms(ctx, notice, grantId, customer),
	]);
};

// Each grant runs in its own transaction so one failing benefit does not roll back the others.
export const grantBenefitsForPurchase = async (
	ctx: GrantContext,
	input: GrantPurchaseInput,
): Promise<void> => {
	await grantBenefits(ctx, input);
	if (input.subscriptionId) await syncSeatBenefits(ctx, input.subscriptionId);
};

const grantBenefits = async (
	ctx: GrantContext,
	input: GrantPurchaseInput,
): Promise<void> => {
	const benefits = input.benefitIds
		? (
				await Promise.all(
					[...new Set(input.benefitIds)].map((benefitId) =>
						ctx.internalAdapter.findBenefitById(benefitId),
					),
				)
			).filter((benefit): benefit is BenefitResponse => benefit !== null)
		: await ctx.internalAdapter.findBenefitsForProducts(input.productIds ?? []);
	if (benefits.length === 0) return;

	let firstGrantId: string | undefined;

	for (const benefit of benefits) {
		const pending = await findOrCreatePendingGrant(ctx, benefit, input);
		if (!pending) continue;
		const provider = fulfillmentProvider(ctx, benefit.type);

		try {
			const { result } = await atomicStateChange<BenefitGrantResponse | null>(
				ctx.adapter,
				ctx.internalAdapter,
				{
					requireTransaction:
						benefit.type === BenefitType.CREDITS || provider !== null,
					execute: async () => {
						if (
							!(await purchaseStillEntitles(ctx, input, pending.customer_id))
						) {
							await revokePendingGrant(ctx, pending);
							return null;
						}
						await emitCustomerStateChanged(ctx, pending.customer_id);
						if (!(await ctx.internalAdapter.shareLockLiveBenefit(benefit.id))) {
							await revokePendingGrant(ctx, pending);
							return null;
						}
						if (
							input.subscriptionId &&
							!(await stillCarried(ctx, input.subscriptionId, pending, benefit))
						) {
							await revokePendingGrant(ctx, pending);
							return null;
						}
						const granted =
							await ctx.internalAdapter.updateBenefitGrantStatusIfCurrent(
								pending.id,
								GRANTABLE_GRANT_STATUSES,
								{
									status: BenefitGrantStatus.GRANTED,
									granted_at: now(),
									expires_at: input.manual?.expiresAt ?? null,
									error: null,
								},
							);
						if (!granted) return null;
						await runGrantAction(ctx, benefit, granted);
						// The sweep can recover a lost hook only if this row commits with the grant.
						if (provider) {
							const prior =
								await ctx.internalAdapter.findBenefitFulfillmentByGrantAndProvider(
									granted.id,
									provider,
								);
							if (!prior) {
								await ctx.internalAdapter.createBenefitFulfillment({
									benefit_grant_id: granted.id,
									provider,
									status: BenefitFulfillmentStatus.PENDING,
								});
							} else {
								await ctx.internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
									prior.id,
									[
										BenefitFulfillmentStatus.PENDING,
										BenefitFulfillmentStatus.FAILED,
										BenefitFulfillmentStatus.REVOCATION_REQUIRED,
										BenefitFulfillmentStatus.DELIVERED,
									],
									{
										status: BenefitFulfillmentStatus.PENDING,
										attempts: 0,
										metadata: null,
										external_ref: null,
										last_error: null,
									},
								);
							}
						}
						return granted;
					},
					event: (granted) =>
						granted
							? {
									type: EventsEnum.BENEFIT_GRANT_GRANTED,
									data: { benefit_grant: granted },
									object_type: "benefit_grant",
									object_id: granted.id,
									api_version: ctx.version,
									request_id: ctx.requestId,
									idempotency_key: generateEventIdempotencyKey(
										EventsEnum.BENEFIT_GRANT_GRANTED,
										granted.id,
									),
								}
							: null,
				},
			);

			if (result) {
				firstGrantId ??= result.id;
				await queueAfterTransactionHook(() =>
					fireBenefitGrantedHook(ctx, benefit, result),
				);
			}
		} catch (error) {
			if (ctx.strictBenefitWrites) throw error;
			const message = error instanceof Error ? error.message : String(error);
			const failed =
				await ctx.internalAdapter.updateBenefitGrantStatusIfCurrent(
					pending.id,
					FAILABLE_GRANT_STATUSES,
					{ status: BenefitGrantStatus.FAILED, error: message },
				);
			if (failed) {
				await ctx.internalAdapter.createEvent({
					type: EventsEnum.BENEFIT_GRANT_FAILED,
					data: { benefit_grant: failed, error: { message } },
					object_type: "benefit_grant",
					object_id: failed.id,
					api_version: ctx.version,
					request_id: ctx.requestId,
					idempotency_key: generateEventIdempotencyKey(
						EventsEnum.BENEFIT_GRANT_FAILED,
						failed.id,
					),
				});
				emitEvent(ctx, {
					type: EventsEnum.BENEFIT_GRANT_FAILED,
					data: { benefit_grant: failed, error: { message } },
				});
			}
		}
	}

	if (firstGrantId && !input.manual) {
		const grantId = firstGrantId;
		await queueAfterTransactionHook(async () => {
			try {
				await enqueueBenefitsReady(ctx, input.customerId, grantId);
			} catch {
				// Email is best-effort.
			}
		});
	}
};

const revokeGrant = async (
	ctx: GrantContext,
	grant: BenefitGrantResponse,
	stillRevocable?: (grant: BenefitGrantResponse) => Promise<boolean>,
): Promise<BenefitGrantResponse | null> => {
	const { result } = await atomicStateChange<BenefitGrantResponse | null>(
		ctx.adapter,
		ctx.internalAdapter,
		{
			execute: async () => {
				if (stillRevocable && !(await stillRevocable(grant))) return null;
				await emitCustomerStateChanged(ctx, grant.customer_id);
				const revoked =
					await ctx.internalAdapter.updateBenefitGrantStatusIfCurrent(
						grant.id,
						REVOCABLE_GRANTED_GRANT_STATUSES,
						{
							status: BenefitGrantStatus.REVOKED,
							revoked_at: now(),
						},
					);
				if (!revoked) return null;
				const keys = await ctx.internalAdapter.findLicenseKeysByGrant(
					revoked.id,
				);
				for (const key of keys) {
					await ctx.internalAdapter.revokeLicenseKeyForGrant(key.id);
				}
				const fulfillments =
					await ctx.internalAdapter.findBenefitFulfillmentsByGrant(revoked.id);
				for (const fulfillment of fulfillments) {
					if (
						fulfillment.status === BenefitFulfillmentStatus.REVOCATION_REQUIRED
					)
						continue;
					const uncertain =
						fulfillment.status !== BenefitFulfillmentStatus.DELIVERED;
					if (uncertain || fulfillment.provider === "SLACK_CONNECT") {
						const flagged =
							await ctx.internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
								fulfillment.id,
								MANUAL_REVOCATION_FULFILLMENT_STATUSES,
								{
									status: BenefitFulfillmentStatus.REVOCATION_REQUIRED,
									last_error: uncertain
										? "Delivery was not confirmed. Check for outstanding invitations or access."
										: "Remove Slack Connect access manually.",
								},
							);
						if (flagged) {
							await emitBenefitFulfillmentEvent(
								ctx,
								flagged,
								"manual_revocation_required",
								{ benefit_grant: revoked },
							);
						}
						continue;
					}
					await ctx.internalAdapter.updateBenefitFulfillmentStatusIfCurrent(
						fulfillment.id,
						REDELIVERABLE_FULFILLMENT_STATUSES,
						{
							status: BenefitFulfillmentStatus.PENDING,
							attempts: 0,
							last_error: null,
							metadata: { ...fulfillment.metadata, revocation_pending: true },
						},
					);
				}
				await ctx.internalAdapter.revokeMeterCreditsForGrant(revoked.id);
				return revoked;
			},
			event: (revoked) =>
				revoked
					? {
							type: EventsEnum.BENEFIT_GRANT_REVOKED,
							data: { benefit_grant: revoked },
							object_type: "benefit_grant",
							object_id: revoked.id,
							api_version: ctx.version,
							request_id: ctx.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.BENEFIT_GRANT_REVOKED,
								revoked.id,
							),
						}
					: null,
		},
	);
	return result;
};

export const announceRevokedGrant = async (
	ctx: GrantContext,
	revoked: BenefitGrantResponse,
): Promise<void> => {
	emitEvent(ctx, {
		type: EventsEnum.BENEFIT_GRANT_REVOKED,
		data: { benefit_grant: revoked },
	});
	const benefit = await ctx.internalAdapter.findBenefitById(revoked.benefit_id);
	await dispatchPluginLifecycleHook(ctx.plugins, "onBenefitRevoked", {
		benefitGrantId: revoked.id,
		benefitId: revoked.benefit_id,
		customerId: revoked.customer_id,
		benefitType: benefit?.type ?? "",
		subscriptionId: revoked.subscription_id,
	});
};

export async function announceRefundRevocations(
	ctx: GrantContext,
	grants: readonly BenefitGrantResponse[],
) {
	for (const grant of grants) {
		try {
			await announceRevokedGrant(ctx, grant);
		} catch (error) {
			ctx.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					details: {
						operation: "benefit_revoke_announce_failed",
						grantId: grant.id,
					},
				},
			);
		}
	}
}

const revokeGrants = async (
	ctx: GrantContext,
	grants: BenefitGrantResponse[],
	stillRevocable?: (grant: BenefitGrantResponse) => Promise<boolean>,
): Promise<void> => {
	for (const grant of grants) {
		try {
			const revoked = await revokeGrant(ctx, grant, stillRevocable);
			if (revoked)
				await queueAfterTransactionHook(() =>
					announceRevokedGrant(ctx, revoked),
				);
		} catch (error) {
			if (ctx.strictBenefitWrites) throw error;
			ctx.logger.error(
				error instanceof Error ? error : new Error(String(error)),
				{
					details: { operation: "benefit_revoke_failed", grantId: grant.id },
				},
			);
		}
	}
};

export const revokeBenefitsForScope = async (
	ctx: GrantContext,
	input: RevokeScopeInput,
): Promise<void> => {
	const grants = await ctx.internalAdapter.findGrantedBenefitGrantsForScope(
		input.customerId,
		input.subscriptionId,
	);
	if (input.meterCredits !== "only") {
		await syncSeatBenefits(ctx, input.subscriptionId);
	}
	if (!input.meterCredits) {
		await revokeGrants(ctx, grants);
		return;
	}
	const selected: BenefitGrantResponse[] = [];
	for (const grant of grants) {
		const benefit = await ctx.internalAdapter.findBenefitById(grant.benefit_id);
		const meterCredit = benefit?.type === BenefitType.CREDITS;
		if (meterCredit === (input.meterCredits === "only")) selected.push(grant);
	}
	await revokeGrants(ctx, selected);
};

const toSeatBenefitSeat = (seat: {
	seat_id: string;
	customer_id: string;
	benefits: BenefitResponse[];
}): SeatBenefitSeat => ({
	seatId: seat.seat_id,
	customerId: seat.customer_id,
	benefits: seat.benefits,
});

const toSeatBenefitGrant = (grant: BenefitGrantResponse): SeatBenefitGrant => ({
	id: grant.id,
	seatId: grant.subscription_seat_id ?? "",
	customerId: grant.customer_id,
	benefitId: grant.benefit_id,
});

const stillCarried = async (
	ctx: GrantContext,
	subscriptionId: string,
	grant: BenefitGrantResponse,
	benefit: BenefitResponse,
): Promise<boolean> => {
	if (!grant.subscription_seat_id) {
		return (
			await ctx.internalAdapter.findCarriedBenefitIds(subscriptionId)
		).includes(benefit.id);
	}
	const seats = await ctx.internalAdapter.findSeatBenefits(
		subscriptionId,
		grant.subscription_seat_id,
	);
	return planSeatBenefits({
		entitled: true,
		seats: seats.map(toSeatBenefitSeat),
		granted: [],
	}).grant.some(
		(seat) =>
			stripPrefix(seat.customerId) === stripPrefix(grant.customer_id) &&
			seat.benefitIds.some((id) => stripPrefix(id) === stripPrefix(benefit.id)),
	);
};

const seatGrantStillRevocable =
	(ctx: GrantContext, subscriptionId: string) =>
	async (grant: BenefitGrantResponse): Promise<boolean> => {
		const status = await ctx.internalAdapter.lockSubscription(subscriptionId);
		const seats = grant.subscription_seat_id
			? await ctx.internalAdapter.findSeatBenefits(
					subscriptionId,
					grant.subscription_seat_id,
				)
			: [];
		return (
			planSeatBenefits({
				entitled: status !== null && ENTITLED_SUBSCRIPTION_STATUSES.has(status),
				seats: seats.map(toSeatBenefitSeat),
				granted: [toSeatBenefitGrant(grant)],
			}).revoke.length > 0
		);
	};

export const syncSeatBenefits = async (
	ctx: GrantContext,
	subscriptionId: string,
): Promise<void> => {
	const { entitled, seats, granted } = await runWithTransaction(
		ctx.adapter,
		async () => {
			const status = await ctx.internalAdapter.lockSubscription(subscriptionId);
			return {
				entitled: status !== null && ENTITLED_SUBSCRIPTION_STATUSES.has(status),
				seats: await ctx.internalAdapter.findSeatBenefits(subscriptionId),
				granted:
					await ctx.internalAdapter.findGrantedSeatBenefitGrants(
						subscriptionId,
					),
			};
		},
	);
	const plan = planSeatBenefits({
		entitled,
		seats: seats.map(toSeatBenefitSeat),
		granted: granted.map(toSeatBenefitGrant),
	});
	for (const seat of plan.grant) {
		await grantBenefits(ctx, {
			customerId: seat.customerId,
			subscriptionId,
			subscriptionSeatId: seat.seatId,
			benefitIds: seat.benefitIds,
		});
	}
	const revoking = new Set(plan.revoke);
	await revokeGrants(
		ctx,
		granted.filter((grant) => revoking.has(grant.id)),
		seatGrantStillRevocable(ctx, subscriptionId),
	);
};

export const revokeBenefitsForSubscriptionBenefits = async (
	ctx: GrantContext,
	input: { customerId: string; subscriptionId: string; benefitIds: string[] },
): Promise<void> => {
	const targets = new Set(input.benefitIds.map(stripPrefix));
	const grants = (
		await ctx.internalAdapter.findGrantedBenefitGrantsForScope(
			input.customerId,
			input.subscriptionId,
		)
	).filter((grant) => targets.has(stripPrefix(grant.benefit_id)));
	await revokeGrants(ctx, grants, async (grant) => {
		await ctx.internalAdapter.lockSubscription(input.subscriptionId);
		const carried = await ctx.internalAdapter.findCarriedBenefitIds(
			input.subscriptionId,
		);
		const benefitId = stripPrefix(grant.benefit_id);
		return !carried.some((id) => stripPrefix(id) === benefitId);
	});
};

export const revokeBenefitsForRefundedPayment = async (
	ctx: GrantContext,
	input: { paymentIntentId: string },
): Promise<BenefitGrantResponse[]> =>
	runWithTransaction(ctx.adapter, async () => {
		await ctx.internalAdapter.lockPaymentIntent(input.paymentIntentId);
		const intent = await ctx.internalAdapter.findPaymentIntentById(
			input.paymentIntentId,
		);
		if (!intent) return [];
		const refunded = await ctx.internalAdapter.sumRefundAmountByPaymentIntent(
			input.paymentIntentId,
			[RefundStatus.SUCCEEDED],
		);
		if (refunded < intent.amount) return [];

		const grants = await ctx.internalAdapter.findBenefitGrantsByPaymentIntent(
			input.paymentIntentId,
		);
		const revoked: BenefitGrantResponse[] = [];
		for (const grant of grants) {
			if (
				grant.subscription_id !== null ||
				grant.status !== BenefitGrantStatus.GRANTED
			) {
				continue;
			}
			const result = await revokeGrant(ctx, grant);
			if (result) revoked.push(result);
		}
		return revoked;
	});

export const grantBenefitManually = async (
	ctx: GrantContext,
	input: { benefitId: string; customerId: string; expiresAt: Date | null },
): Promise<BenefitGrantResponse> => {
	const benefit = await ctx.internalAdapter.findBenefitById(input.benefitId);
	if (!benefit) {
		throw new ApiError(
			`Benefit ${addPrefix("benefits", input.benefitId)} not found`,
			"BENEFIT_NOT_FOUND",
			404,
		);
	}
	const customer = await ctx.internalAdapter.findCustomerById(input.customerId);
	if (!customer) {
		throw new ApiError(
			`Customer ${addPrefix("customers", input.customerId)} not found`,
			"CUSTOMER_NOT_FOUND",
			404,
		);
	}
	if (input.expiresAt && input.expiresAt.getTime() <= now().getTime()) {
		throw new ApiError(
			"expires_at must be in the future",
			"BENEFIT_GRANT_EXPIRY_IN_PAST",
			400,
		);
	}

	const existing = await ctx.internalAdapter.findBenefitGrantByScope(
		benefit.id,
		customer.id,
		null,
		null,
	);
	if (existing?.status === BenefitGrantStatus.GRANTED) {
		throw new ApiError(
			`Customer ${customer.id} already holds benefit ${benefit.id} by hand`,
			"BENEFIT_GRANT_ALREADY_GRANTED",
			409,
		);
	}

	await grantBenefitsForPurchase(ctx, {
		customerId: customer.id,
		benefitIds: [benefit.id],
		manual: { expiresAt: input.expiresAt },
	});

	const grant = await ctx.internalAdapter.findBenefitGrantByScope(
		benefit.id,
		customer.id,
		null,
		null,
	);
	if (!grant) {
		throw new ApiError(
			`Benefit ${benefit.id} could not be granted to customer ${customer.id}`,
			"BENEFIT_GRANT_ALREADY_GRANTED",
			409,
		);
	}
	return grant;
};

export const revokeBenefitGrantManually = async (
	ctx: GrantContext,
	grantId: string,
): Promise<BenefitGrantResponse> => {
	const grant = await ctx.internalAdapter.findBenefitGrantById(grantId);
	if (!grant) {
		throw new ApiError(
			`Benefit grant ${grantId} not found`,
			"BENEFIT_GRANT_NOT_FOUND",
			404,
		);
	}
	if (grant.status === BenefitGrantStatus.REVOKED) {
		throw new ApiError(
			`Benefit grant ${grant.id} is already revoked`,
			"BENEFIT_GRANT_ALREADY_REVOKED",
			409,
		);
	}
	if (grant.status !== BenefitGrantStatus.GRANTED) {
		throw new ApiError(
			`Benefit grant ${grant.id} is ${grant.status} and holds no access to revoke`,
			"BENEFIT_GRANT_NOT_GRANTED",
			409,
		);
	}
	const revoked = await revokeGrant(ctx, grant);
	if (!revoked) {
		throw new ApiError(
			`Benefit grant ${grant.id} is already revoked`,
			"BENEFIT_GRANT_ALREADY_REVOKED",
			409,
		);
	}
	await announceRevokedGrant(ctx, revoked);
	return revoked;
};

export const expireDueBenefitGrants = async (
	ctx: GrantContext,
	limit: number,
): Promise<number> => {
	const due = await ctx.internalAdapter.findBenefitGrantsDueForExpiry(
		now(),
		limit,
	);
	await revokeGrants(ctx, due);
	return due.length;
};
