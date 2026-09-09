import { ApiError } from "@senly/errors";
import type {
	PaymentProvider as ProviderId,
	TransactionStatus,
} from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalQueues } from "@/core/types/queues.interface";

/**
 * Operations a payment provider may implement. Routing is capability-driven, not
 * provider-conditional: the engine asks "who can INITIATE_PUSH?" rather than
 * branching on a provider name. New providers advertise what they support; the
 * core never grows an `if`/`switch` per provider.
 */
export enum ProviderCapability {
	/** Initiate a customer-facing payment prompt (e.g. M-Pesa STK push). */
	INITIATE_PUSH = "INITIATE_PUSH",
	/** Accept customer-initiated (C2B/Paybill) payments. */
	COLLECT_C2B = "COLLECT_C2B",
	/** Query the authoritative state of a transaction from the provider. */
	QUERY_STATUS = "QUERY_STATUS",
	/** Reverse/refund a completed transaction. */
	REVERSE = "REVERSE",
	/** Batch-pull historical transactions for reconciliation. */
	PULL_TRANSACTIONS = "PULL_TRANSACTIONS",
	/** Register the provider's validation/confirmation callback URLs. */
	REGISTER_CALLBACKS = "REGISTER_CALLBACKS",
}

/** Ambient dependencies a provider needs to initiate work. */
export interface ProviderInitiationContext {
	queues: InternalQueues;
}

/** A request to query the authoritative state of a provider transaction. */
export interface ProviderStatusQuery {
	/** The provider-side reference recorded on the intent/transaction. */
	providerTransactionId: string;
}

/** A request to reverse (refund) a previously completed provider transaction. */
export interface ProviderReversalRequest {
	/** The provider-side transaction id of the original completed payment. */
	providerTransactionId: string;
	/** Amount to reverse, in the smallest currency unit. */
	amount: number;
	remarks?: string;
	occasion?: string;
}

/**
 * The synchronous acknowledgement of a reversal request. The authoritative
 * outcome (success/failure) arrives asynchronously at the provider result
 * callback; `originatorConversationId`/`conversationId` are persisted on the
 * refund so that async result can be correlated back to it. `accepted` reflects
 * only whether the provider accepted the request for processing.
 */
export interface NormalizedReversalAck {
	accepted: boolean;
	originatorConversationId: string | null;
	conversationId: string | null;
	raw: unknown;
}

/**
 * A provider's authoritative transaction state, normalized across providers.
 * `status === null` means the provider could not yet determine a terminal
 * outcome (still processing / indeterminate) — callers must not transition on
 * it. `raw` preserves the provider payload for audit.
 */
export interface NormalizedTransactionState {
	status: TransactionStatus | null;
	providerReference: string | null;
	amount: number | null;
	raw: unknown;
}

/**
 * The provider contract. Implementations wrap a concrete provider (Daraja,
 * Stripe, …) and expose a normalized, capability-gated surface to the payment
 * engine. Methods for deferred capabilities (reverse, pull) are added behind
 * their `ProviderCapability` as those integrations land.
 */
export interface PaymentProvider {
	/** Stable provider identifier, matching `payment_intents.payment_provider`. */
	readonly id: ProviderId;
	/** The capabilities this provider advertises. */
	capabilities(): readonly ProviderCapability[];
	/** Whether this provider advertises a given capability. */
	supports(capability: ProviderCapability): boolean;
	/**
	 * Initiate a provider payment for an intent. Implementations enqueue the work
	 * onto the async spine; no synchronous provider I/O happens here.
	 */
	initiate(
		context: ProviderInitiationContext,
		intent: PaymentIntentResponse,
	): Promise<void>;
	/**
	 * Query the provider for the authoritative state of a transaction. Present
	 * only on providers advertising `QUERY_STATUS`; used for lost-callback
	 * recovery and reconciliation. Synchronous where the provider supports it
	 * (e.g. M-Pesa STK Query).
	 */
	queryStatus?(query: ProviderStatusQuery): Promise<NormalizedTransactionState>;
	/**
	 * Reverse (refund) a completed provider transaction. Present only on providers
	 * advertising `REVERSE`. The call synchronously acknowledges acceptance; the
	 * terminal outcome arrives asynchronously via the provider result callback.
	 */
	reverse?(request: ProviderReversalRequest): Promise<NormalizedReversalAck>;
}

/**
 * Routes payment work to a registered provider by id, gated on capability.
 * Behaves like the portable-schema resolver: callers express intent, the
 * registry resolves the implementation that can satisfy it. No provider names
 * are hardcoded in the engine — providers register themselves.
 */
export class ProviderRegistry {
	private readonly providers = new Map<ProviderId, PaymentProvider>();

	/** Register (or replace) a provider implementation. */
	register(provider: PaymentProvider): this {
		this.providers.set(provider.id, provider);
		return this;
	}

	/** Whether a provider is registered. */
	has(id: ProviderId): boolean {
		return this.providers.has(id);
	}

	/** All registered providers. */
	list(): readonly PaymentProvider[] {
		return [...this.providers.values()];
	}

	/**
	 * Resolve a provider by id, or throw the same `PAYMENT_PROVIDER_NOT_SUPPORTED`
	 * error the engine raised before the registry existed.
	 */
	resolve(id: ProviderId): PaymentProvider {
		const provider = this.providers.get(id);
		if (!provider) {
			throw new ApiError(
				`Provider ${id} is not supported`,
				"PAYMENT_PROVIDER_NOT_SUPPORTED",
				400,
			);
		}
		return provider;
	}

	/** The capabilities advertised by a registered provider. */
	capabilities(id: ProviderId): readonly ProviderCapability[] {
		return this.resolve(id).capabilities();
	}

	/**
	 * Resolve a provider and assert it supports a capability, or throw
	 * `PAYMENT_CAPABILITY_UNSUPPORTED`. Returns the provider for chaining.
	 */
	assertSupports(
		id: ProviderId,
		capability: ProviderCapability,
	): PaymentProvider {
		const provider = this.resolve(id);
		if (!provider.supports(capability)) {
			throw new ApiError(
				`Provider ${id} does not support ${capability}`,
				"PAYMENT_CAPABILITY_UNSUPPORTED",
				400,
			);
		}
		return provider;
	}
}
