import type { Currency, Money } from "@senly/shared";

export interface SplitPayoutBalance {
	readonly available: Money<Currency>;
	readonly recordedAt: number;
}

export interface SendSplitPayoutInput {
	originatorConversationId: string;
	phoneNumber: string;
	currency: Currency;
	amount: number;
	remarks: string;
	resultUrl: string;
	timeoutUrl: string;
	signal?: AbortSignal;
}

export interface SendSplitPayoutAck {
	originatorConversationId: string;
	conversationId: string;
}

export interface ClassifiedSendFailure {
	outcome: "unknown" | "rejected";
	failureCode: string;
	retryable: boolean;
}

export type ParsedSplitPayoutCallback = {
	originatorConversationId: string;
	conversationId: string;
	providerCode: string;
	providerMessage: string;
	fundingBalance?: SplitPayoutBalance;
	isStatusQueryResult?: boolean;
} & (
	| {
			success: true;
			payment: Money<Currency> & { readonly recipient: string };
			transactionId: string;
			completedAt: number;
			interim?: false;
			retryable: false;
	  }
	| {
			success: false;
			transactionId: string | null;
			interim?: boolean;
			retryable: boolean;
	  }
);

export interface ParsedSplitPayoutTimeout {
	originatorConversationId: string | null;
	conversationId: string | null;
	providerCode: string;
	providerMessage: string;
}

export interface QuerySplitPayoutStatusInput {
	originatorConversationId: string;
	conversationId?: string | null;
	resultUrl: string;
	timeoutUrl: string;
	signal?: AbortSignal;
}

export interface SplitPayoutTransport {
	readonly callTimeoutMs?: number;
	readonly resultCallbackPath: string;
	readonly timeoutCallbackPath: string;
	resolveCallbackBaseUrl?(): string | undefined;
	findBalanceShortfall(
		input: Money<Currency>,
	): Promise<SplitPayoutBalance | null>;
	sendPayout(input: SendSplitPayoutInput): Promise<SendSplitPayoutAck>;
	queryPayoutStatus?(input: QuerySplitPayoutStatusInput): Promise<void>;
	resolveStatusQueryOriginatorId?(
		queryOriginatorConversationId: string,
		conversationId: string | null,
	): Promise<string | null>;
	classifySendFailure(cause: unknown): ClassifiedSendFailure;
	// STRUCTURAL: parses an unvalidated provider callback body at the transport boundary.
	parseResultCallback(body: unknown): ParsedSplitPayoutCallback;
	// STRUCTURAL: parses an unvalidated provider timeout callback body at the transport boundary.
	parseTimeoutCallback(body: unknown): ParsedSplitPayoutTimeout;
	recordAccountFunds(funds: SplitPayoutBalance): Promise<void>;
	signCallbackToken(
		splitPayoutId: string,
		now: Date,
		kind?: "result" | "timeout",
	): string | null;
	verifyCallbackToken(
		token: string | null | undefined,
		now: Date,
		kind?: "result" | "timeout",
	): string | null;
	hasCallbackTokenSecret(): boolean;
	isAllowedCallbackIp(sourceIp: string | null): boolean;
}

export type SplitPayoutFactory = (context: {
	readonly resultCallbackPath: string;
	readonly timeoutCallbackPath: string;
	readonly cache?: {
		get(key: string): Promise<string | null>;
		set(key: string, value: string, ttlMs: number): Promise<void>;
	};
}) => SplitPayoutTransport;
