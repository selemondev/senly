import { ApiError } from "@senly/errors";
import type {
	PaymentProvider as ProviderId,
	TransactionStatus,
} from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalQueues } from "@/core/types/queues.interface";

/** Routing is capability-driven, so the engine never branches on a provider name. */
export enum ProviderCapability {
	/** A customer-facing prompt such as an M-Pesa STK push. */
	INITIATE_PUSH = "INITIATE_PUSH",
	/** Customer-initiated C2B/Paybill payments. */
	COLLECT_C2B = "COLLECT_C2B",
	QUERY_STATUS = "QUERY_STATUS",
	REVERSE = "REVERSE",
	PULL_TRANSACTIONS = "PULL_TRANSACTIONS",
	REGISTER_CALLBACKS = "REGISTER_CALLBACKS",
}

export interface ProviderInitiationContext {
	queues: InternalQueues;
}

export interface ProviderStatusQuery {
	providerTransactionId: string;
}

export interface ProviderReversalRequest {
	providerTransactionId: string;
	/** Minor units. */
	amount: number;
	remarks?: string;
	occasion?: string;
}

/** The outcome arrives at the result callback, matched by `originatorConversationId`/`conversationId`. */
export interface NormalizedReversalAck {
	accepted: boolean;
	originatorConversationId: string | null;
	conversationId: string | null;
	raw: unknown;
}

/** `status === null` means the outcome is not yet known, so callers must not transition on it. */
export interface NormalizedTransactionState {
	status: TransactionStatus | null;
	providerReference: string | null;
	amount: number | null;
	raw: unknown;
}

export interface PaymentProvider {
	/** Matches `payment_intents.payment_provider`. */
	readonly id: ProviderId;
	capabilities(): readonly ProviderCapability[];
	supports(capability: ProviderCapability): boolean;
	/** Only enqueues; no synchronous provider I/O happens here. */
	initiate(
		context: ProviderInitiationContext,
		intent: PaymentIntentResponse,
	): Promise<void>;
	/** Present only with `QUERY_STATUS`; used for lost-callback recovery and reconciliation. */
	queryStatus?(query: ProviderStatusQuery): Promise<NormalizedTransactionState>;
	/** Present only with `REVERSE`; the terminal outcome arrives later via the result callback. */
	reverse?(request: ProviderReversalRequest): Promise<NormalizedReversalAck>;
}

export class ProviderRegistry {
	private readonly providers = new Map<ProviderId, PaymentProvider>();

	/** Replaces any provider with the same id. */
	register(provider: PaymentProvider): this {
		this.providers.set(provider.id, provider);
		return this;
	}

	has(id: ProviderId): boolean {
		return this.providers.has(id);
	}

	list(): readonly PaymentProvider[] {
		return [...this.providers.values()];
	}

	/** Throws `PAYMENT_PROVIDER_NOT_SUPPORTED` for an unknown id. */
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

	capabilities(id: ProviderId): readonly ProviderCapability[] {
		return this.resolve(id).capabilities();
	}

	/** Throws `PAYMENT_CAPABILITY_UNSUPPORTED` when the provider lacks the capability. */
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
