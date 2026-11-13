import { ApiError } from "@senly/errors";
import type {
	PaymentProvider as ProviderId,
	TransactionStatus,
} from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalQueues } from "@/core/types/queues.interface";

export enum ProviderCapability {
	INITIATE_PUSH = "INITIATE_PUSH",
	COLLECT_C2B = "COLLECT_C2B",
	QUERY_STATUS = "QUERY_STATUS",
	REVERSE = "REVERSE",
	PULL_TRANSACTIONS = "PULL_TRANSACTIONS",
	REGISTER_CALLBACKS = "REGISTER_CALLBACKS",
}

export interface ProviderInitiationContext {
	queues: InternalQueues;
	delayMs?: number;
}

export interface ProviderStatusQuery {
	providerTransactionId: string;
}

export interface ProviderReversalRequest {
	providerTransactionId: string;
	amount: number;
	remarks?: string;
	occasion?: string;
}

export interface NormalizedReversalAck {
	accepted: boolean;
	originatorConversationId: string | null;
	conversationId: string | null;
	raw: unknown;
}

export interface NormalizedTransactionState {
	status: TransactionStatus | null;
	providerReference: string | null;
	amount: number | null;
	raw: unknown;
}

export interface PaymentProvider {
	readonly id: ProviderId;
	capabilities(): readonly ProviderCapability[];
	supports(capability: ProviderCapability): boolean;
	initiate(
		context: ProviderInitiationContext,
		intent: PaymentIntentResponse,
	): Promise<void>;
	queryStatus?(query: ProviderStatusQuery): Promise<NormalizedTransactionState>;
	reverse?(request: ProviderReversalRequest): Promise<NormalizedReversalAck>;
}

export class ProviderRegistry {
	private readonly providers = new Map<ProviderId, PaymentProvider>();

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
