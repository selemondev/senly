import { ApiError } from "@senly/errors";
import { transitionBenefitGrant } from "@senly/machines/benefit_grant/benefit_grant.transition.machine";
import {
	BenefitGrantStatus,
	BenefitType,
	EventsEnum,
	LicenseKeyStatus,
} from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { dispatchPluginLifecycleHook } from "@/core/plugins/runtime";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import type { BenefitGrantResponse, BenefitResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import { buildBenefitPortalUrl } from "@/core/utils/checkout-links";

import { signBenefitPortalToken } from "./benefit-portal-token";
import {
	DEFAULT_LICENSE_KEY_PREFIX,
	generateLicenseKey,
	maskLicenseKey,
} from "./license-key";

type GrantContext = PaymentContext & { requestId?: string };

type GrantPurchaseInput = {
	customerId: string;
	productIds?: string[];
	benefitIds?: string[];
	subscriptionId?: string | null;
	paymentIntentId?: string | null;
};

type RevokeScopeInput = {
	customerId: string;
	subscriptionId: string;
};

// The only try/catch caller wraps just the `benefit_grants` insert, whose únique
// constraints are the two grant-scope partial indexes. The shared detector is
// driver-agnostic (Postgres "duplicate key" / MySQL "duplicate entry"), so no
// index-name narrowing is needed — and index-name matching alone would miss
// MySQL, whose message omits the index name.
const isUniqueViolation = (error: unknown): boolean =>
	isUniqueConstraintViolation(error);

// Runs the per-benefit-type side effect that materializes a granted benefit.
// MUST be called only by the transaction that won the PENDING -> GRANTED CAS,
// and inside that same transaction, so the effect commits atomically with the
// status flip (or rolls back together on failure).
const runGrantAction = async (
	ctx: GrantContext,
	benefit: BenefitResponse,
	grant: BenefitGrantResponse,
): Promise<void> => {
	const properties = (grant.properties ?? {}) as Record<string, unknown>;

	switch (benefit.type) {
		case BenefitType.CREDITS: {
			const meterSlug = properties.meter_slug as string | undefined;
			const units = properties.units as number | undefined;
			if (!meterSlug || typeof units !== "number") {
				throw new ApiError(
					`Credits benefit ${benefit.id} is missing meter_slug/units`,
					"BENEFIT_GRANT_INVALID_PROPERTIES",
					400,
				);
			}
			const meter = await ctx.internalAdapter.findMeterBySlug(meterSlug);
			if (!meter) {
				throw new ApiError(
					`Meter '${meterSlug}' for credits benefit ${benefit.id} not found`,
					"BENEFIT_GRANT_METER_NOT_FOUND",
					404,
				);
			}
			// Credits are denominated in meter units, not KES. We deliberately do
			// NOT post a ledger entry (creditsGrantedPosting) here: the ledger is a
			// money ledger and meter units are not currency. Balance lives in the
			// append-only customer_meter_credits table.
			await ctx.internalAdapter.insertCustomerMeterCredit({
				customer_id: grant.customer_id,
				meter_id: meter.id,
				amount: units,
				benefit_grant_id: grant.id,
				description: `Credits from benefit ${benefit.slug}`,
			});
			return;
		}
		case BenefitType.LICENSE_KEYS: {
			const prefix =
				(properties.prefix as string | undefined) ?? DEFAULT_LICENSE_KEY_PREFIX;
			const limitActivations =
				(properties.limit_activations as number | undefined) ?? null;
			const expiresDays = properties.expires_days as number | undefined;
			const expiresAt = expiresDays
				? new Date(Date.now() + expiresDays * 24 * 60 * 60 * 1000)
				: null;
			const key = generateLicenseKey(prefix);
			await ctx.internalAdapter.createLicenseKey({
				benefit_grant_id: grant.id,
				customer_id: grant.customer_id,
				key,
				display_key: maskLicenseKey(key),
				limit_activations: limitActivations,
				expires_at: expiresAt,
			});
			return;
		}
		// CUSTOM and FEATURE_FLAG have no materialization: consumers react to the
		// grant lifecycle (events/hooks) or read the flag from grant.properties.
		default:
			return;
	}
};

// Move an existing grant back to PENDING so it can be (re)executed. REVOKED
// grants use REGRANT; FAILED grants use RETRY. Returns the PENDING grant, or
// null if it could not be reset (lost race / unexpected status).
const resetGrantToPending = async (
	ctx: GrantContext,
	grant: BenefitGrantResponse,
): Promise<BenefitGrantResponse | null> => {
	if (grant.status === BenefitGrantStatus.PENDING) return grant;

	if (grant.status === BenefitGrantStatus.REVOKED) {
		transitionBenefitGrant(BenefitGrantStatus.REVOKED, { type: "REGRANT" });
		return ctx.internalAdapter.updateBenefitGrantStatusIfCurrent(
			grant.id,
			[BenefitGrantStatus.REVOKED],
			{ status: BenefitGrantStatus.PENDING, revoked_at: null, error: null },
		);
	}

	if (grant.status === BenefitGrantStatus.FAILED) {
		transitionBenefitGrant(BenefitGrantStatus.FAILED, { type: "RETRY" });
		return ctx.internalAdapter.updateBenefitGrantStatusIfCurrent(
			grant.id,
			[BenefitGrantStatus.FAILED],
			{ status: BenefitGrantStatus.PENDING, error: null },
		);
	}

	// GRANTED: nothing to do — already active.
	return null;
};

// Find-or-create the scoped grant for (benefit, customer, subscription|null),
// respecting the partial unique indexes. A REVOKED/FAILED grant is reset to
// PENDING; a GRANTED one is returned as-is (caller skips it).
const findOrCreatePendingGrant = async (
	ctx: GrantContext,
	benefit: BenefitResponse,
	input: GrantPurchaseInput,
): Promise<BenefitGrantResponse | null> => {
	const subscriptionId = input.subscriptionId ?? null;
	const existing = await ctx.internalAdapter.findBenefitGrantByScope(
		benefit.id,
		input.customerId,
		subscriptionId,
	);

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
			properties: (benefit.properties ?? {}) as Record<string, unknown>,
		});
	} catch (error) {
		// Concurrent create hit the scoped unique index — re-read and reset.
		if (isUniqueViolation(error)) {
			const raced = await ctx.internalAdapter.findBenefitGrantByScope(
				benefit.id,
				input.customerId,
				subscriptionId,
			);
			if (raced) {
				return raced.status === BenefitGrantStatus.GRANTED
					? null
					: resetGrantToPending(ctx, raced);
			}
		}
		throw error;
	}
};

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

// Mint the customer's stateless portal token and enqueue ONE "benefits ready"
// magic-link email. Called only when at least one grant newly transitioned
// PENDING -> GRANTED this run, so re-grants (renewals, retries where everything
// was already GRANTED) never re-send. Best-effort: a missing email adapter/queue
// or secret is a no-op — email delivery must never fail the grant itself.
const enqueueBenefitsReadyEmail = async (
	ctx: GrantContext,
	customerId: string,
): Promise<void> => {
	const queues = ctx.internalQueues;
	if (!queues?.email || !ctx.secret || !ctx.baseURL) return;

	const customer = await ctx.internalAdapter.findCustomerById(customerId);
	if (!customer?.email) return;

	const token = signBenefitPortalToken(customerId, ctx.secret);
	const portalLink = buildBenefitPortalUrl(ctx.baseURL, token);

	await enqueueEmail(queues, {
		type: "benefits.ready",
		to: customer.email,
		customer_id: customerId,
		data: { portal_link: portalLink },
	});
};

// Grant every benefit attached to the purchased products. Idempotent: the
// scoped uniques + find-or-create prevent duplicate grants, and the per-type
// action runs only for the transaction that wins the PENDING -> GRANTED CAS, so
// re-running for the same scope never double-issues credits or license keys.
// Each grant is applied in its own transaction so one failing benefit does not
// roll back the others.
export const grantBenefitsForPurchase = async (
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

	// Track whether any grant newly transitioned to GRANTED this call so the
	// "benefits ready" email is sent once on first grant, not on every re-grant.
	let grantedSomethingNew = false;

	for (const benefit of benefits) {
		const pending = await findOrCreatePendingGrant(ctx, benefit, input);
		if (!pending) continue;

		try {
			transitionBenefitGrant(BenefitGrantStatus.PENDING, {
				type: "GRANT_SUCCEEDED",
			});

			const { result } = await atomicStateChange<BenefitGrantResponse | null>(
				ctx.adapter,
				ctx.internalAdapter,
				{
					execute: async () => {
						const granted =
							await ctx.internalAdapter.updateBenefitGrantStatusIfCurrent(
								pending.id,
								[BenefitGrantStatus.PENDING],
								{
									status: BenefitGrantStatus.GRANTED,
									granted_at: new Date(),
									error: null,
								},
							);
						// Lost the CAS (another run already granted) — no-op, no effect.
						if (!granted) return null;
						await runGrantAction(ctx, benefit, granted);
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
				grantedSomethingNew = true;
				await fireBenefitGrantedHook(ctx, benefit, result);
			}
		} catch (error) {
			// The action (or CAS) failed; the transaction rolled back so the grant is
			// still PENDING. Record the failure so it can be retried later.
			const message = error instanceof Error ? error.message : String(error);
			const failed =
				await ctx.internalAdapter.updateBenefitGrantStatusIfCurrent(
					pending.id,
					[BenefitGrantStatus.PENDING],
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

	// One magic-link email per grant call that produced at least one new grant.
	// Kept out of the per-benefit loop and out of any DB transaction so email
	// delivery is decoupled from grant correctness.
	if (grantedSomethingNew) {
		try {
			await enqueueBenefitsReadyEmail(ctx, input.customerId);
		} catch {
			// Email is best-effort; a failure here must not undo successful grants.
		}
	}
};

export const retryBenefitsForPayment = async (
	ctx: GrantContext,
	input: { customerId: string; paymentIntentId: string },
): Promise<void> => {
	const grants = await ctx.internalAdapter.findBenefitGrantsByPaymentIntent(
		input.paymentIntentId,
	);
	if (grants.length === 0) return;

	await grantBenefitsForPurchase(ctx, {
		customerId: input.customerId,
		benefitIds: grants.map((grant) => grant.benefit_id),
		paymentIntentId: input.paymentIntentId,
	});
};

// Revoke every GRANTED grant for a (customer, subscription) scope. Credits are
// NOT clawed back — customer_meter_credits is append-only by design. License
// keys are CAS-revoked. Each revoke runs in its own transaction.
export const revokeBenefitsForScope = async (
	ctx: GrantContext,
	input: RevokeScopeInput,
): Promise<void> => {
	const grants = await ctx.internalAdapter.findGrantedBenefitGrantsForScope(
		input.customerId,
		input.subscriptionId,
	);

	for (const grant of grants) {
		try {
			transitionBenefitGrant(BenefitGrantStatus.GRANTED, { type: "REVOKE" });

			const { result } = await atomicStateChange<BenefitGrantResponse | null>(
				ctx.adapter,
				ctx.internalAdapter,
				{
					execute: async () => {
						const revoked =
							await ctx.internalAdapter.updateBenefitGrantStatusIfCurrent(
								grant.id,
								[BenefitGrantStatus.GRANTED],
								{
									status: BenefitGrantStatus.REVOKED,
									revoked_at: new Date(),
								},
							);
						if (!revoked) return null;
						// License keys are the only per-type revoke action; credits stay.
						const keys = await ctx.internalAdapter.findLicenseKeysByGrant(
							revoked.id,
						);
						for (const key of keys) {
							await ctx.internalAdapter.updateLicenseKeyStatusIfCurrent(
								key.id,
								[LicenseKeyStatus.GRANTED],
								LicenseKeyStatus.REVOKED,
							);
						}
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

			if (result) {
				emitEvent(ctx, {
					type: EventsEnum.BENEFIT_GRANT_REVOKED,
					data: { benefit_grant: result },
				});
				// Look up the benefit type so revoke hooks match grant hooks — plugins
				// (Discord/GitHub/Slack) key their reversal action off benefitType and
				// must not receive an empty string.
				const benefit = await ctx.internalAdapter.findBenefitById(
					result.benefit_id,
				);
				await dispatchPluginLifecycleHook(ctx.plugins, "onBenefitRevoked", {
					benefitGrantId: result.id,
					benefitId: result.benefit_id,
					customerId: result.customer_id,
					benefitType: benefit?.type ?? "",
					subscriptionId: result.subscription_id,
				});
			}
		} catch {
			// A single grant failing to revoke should not block the rest.
		}
	}
};
