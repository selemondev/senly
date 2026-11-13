import { ApiError, SenlyError } from "@senly/errors";
import type {
	PaymentProvider as ProviderId,
	TransactionStatus,
} from "@senly/shared";
import { isProviderId } from "@senly/shared";

import type { PaymentIntentResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

export enum ProviderCapability {
	INITIATE_PUSH = "INITIATE_PUSH",
	COLLECT_C2B = "COLLECT_C2B",
	QUERY_STATUS = "QUERY_STATUS",
	REFUND = "REFUND",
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

export interface ProviderRefundRequest {
	providerTransactionId: string;
	amount: number;
	remarks?: string;
	occasion?: string;
}

export interface NormalizedRefundAck {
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

export interface ProviderCallbackRequest {
	body: unknown;
	headers: Headers;
	url: string | null;
	sourceIp: string | null;
}

export type ProviderCallbackContext = Pick<
	PaymentContext,
	"internalAdapter" | "options" | "logger"
>;

export interface ProviderCallbackVerification {
	/** A payment intent ID that the provider proved it owns, for a callback that arrives before the intent stores its transaction ID. */
	attestedIntentId?: string;
}

export interface NormalizedPaymentCallback {
	providerTransactionId: string;
	paymentIntentId: string | null;
	providerEventId: string;
	providerReceiptNumber: string | null;
	resultCode: number | string;
	resultDescription: string;
	amount: number | null;
	raw: Record<string, unknown>;
}

export interface ProviderAmountRules {
	/** Minor units in the smallest amount the provider settles. */
	unit: number;
	/** Throws an `ApiError` when the provider cannot collect the amount. */
	assertChargeable(minorUnits: number): void;
	/** Throws an `ApiError` when the provider cannot refund the requested amount. */
	assertRefundable(requested: number, refundable: number): void;
}

export interface PaymentProvider {
	readonly id: ProviderId;
	/** Name that appears in messages about the provider, for example `M-PESA`. */
	readonly displayName: string;
	/** Provider account ID that jobs written for this provider carry. */
	readonly accountId: string;
	/** Ledger account, ending in `_CLEARING`, that holds money the provider has received. */
	readonly clearingAccount: string;
	readonly amounts: ProviderAmountRules;
	capabilities(): readonly ProviderCapability[];
	supports(capability: ProviderCapability): boolean;
	initiate(
		context: ProviderInitiationContext,
		intent: PaymentIntentResponse,
	): Promise<void>;
	queryStatus?(query: ProviderStatusQuery): Promise<NormalizedTransactionState>;
	/** Reads the provider failure code from a status query result. */
	failureCode?(state: NormalizedTransactionState): number | string | null;
	/** Throws an `ApiError` when the callback request is not authentic. */
	verifyCallback?(
		context: ProviderCallbackContext,
		request: ProviderCallbackRequest,
	): Promise<ProviderCallbackVerification | undefined>;
	/** Returns `null` when the request is not a payment result. */
	parseCallback?(
		request: ProviderCallbackRequest,
	): NormalizedPaymentCallback | null;
	refund?(request: ProviderRefundRequest): Promise<NormalizedRefundAck>;
}

const MAX_ACCOUNT_ID_LENGTH = 64;
const CLEARING_ACCOUNT_PATTERN = /^[A-Z][A-Z0-9_]{1,54}_CLEARING$/;

export class ProviderRegistry {
	private readonly providers = new Map<ProviderId, PaymentProvider>();

	register(provider: PaymentProvider): this {
		if (!isProviderId(provider.id)) {
			throw new SenlyError(
				`Provider ID "${provider.id}" is not valid. A provider ID must have 2 to 32 uppercase letters, digits or underscores, and must start with a letter.`,
			);
		}
		if (!CLEARING_ACCOUNT_PATTERN.test(provider.clearingAccount)) {
			throw new SenlyError(
				`Clearing account "${provider.clearingAccount}" is not valid. A clearing account has up to 64 uppercase letters, digits or underscores, starts with a letter and ends in _CLEARING.`,
			);
		}
		for (const other of this.providers.values()) {
			if (
				other.id !== provider.id &&
				other.clearingAccount === provider.clearingAccount
			) {
				throw new SenlyError(
					`Clearing account "${provider.clearingAccount}" already belongs to provider ${other.id}. Each provider needs its own clearing account.`,
				);
			}
		}
		if (
			provider.accountId.trim().length === 0 ||
			provider.accountId.length > MAX_ACCOUNT_ID_LENGTH
		) {
			throw new SenlyError(
				`Account ID "${provider.accountId}" is not valid. A provider account ID has 1 to ${MAX_ACCOUNT_ID_LENGTH} characters.`,
			);
		}
		this.providers.set(provider.id, provider);
		return this;
	}

	has(id: ProviderId): boolean {
		return this.providers.has(id);
	}

	get(id: ProviderId): PaymentProvider | undefined {
		return this.providers.get(id);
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
