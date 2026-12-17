import { SenlyError } from "@senly/errors";

import type { SenlyPluginContext } from "@/core/plugins/types";

import type { SplitDestination } from "./types";

export const SPLIT_MOBILE_MONEY_RESULT_PATH =
	"/splits/callbacks/mobile-money/result";
export const SPLIT_MOBILE_MONEY_TIMEOUT_PATH =
	"/splits/callbacks/mobile-money/timeout";

export interface SplitPayoutBalanceShortfall {
	account: string;
	available: number;
	recordedAt: number;
}

export interface SendSplitPayoutInput {
	originatorConversationId: string;
	phoneNumber: string;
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

export interface ParsedSplitPayoutCallback {
	originatorConversationId: string;
	conversationId: string;
	success: boolean;
	providerCode: string;
	providerMessage: string;
	transactionId: string | null;
	completedAt?: number;
	utilityAccountFunds?: number;
	workingAccountFunds?: number;
	chargesPaidAccountFunds?: number;
	interim?: boolean;
	retryable: boolean;
	isStatusQueryResult?: boolean;
}

export interface ParsedSplitPayoutTimeout {
	originatorConversationId: string | null;
	conversationId: string | null;
	providerCode: string;
	providerMessage: string;
}

export interface SplitPayoutAccountFunds {
	completedAt?: number;
	utilityAccountFunds?: number;
	workingAccountFunds?: number;
	chargesPaidAccountFunds?: number;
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
	findBalanceShortfall(input: {
		amount: number;
	}): Promise<SplitPayoutBalanceShortfall | null>;
	sendPayout(input: SendSplitPayoutInput): Promise<SendSplitPayoutAck>;
	queryPayoutStatus?(input: QuerySplitPayoutStatusInput): Promise<void>;
	resolveStatusQueryOriginatorId?(
		queryOriginatorConversationId: string,
	): Promise<string | null>;
	classifySendFailure(cause: unknown): ClassifiedSendFailure;
	// STRUCTURAL: parses an unvalidated provider callback body at the transport boundary.
	parseResultCallback(body: unknown): ParsedSplitPayoutCallback;
	// STRUCTURAL: parses an unvalidated provider timeout callback body at the transport boundary.
	parseTimeoutCallback(body: unknown): ParsedSplitPayoutTimeout;
	recordAccountFunds(funds: SplitPayoutAccountFunds): Promise<void>;
	signCallbackToken(splitPayoutId: string, now: Date): string | null;
	verifyCallbackToken(
		token: string | null | undefined,
		now: Date,
	): string | null;
	hasCallbackTokenSecret(): boolean;
	isAllowedCallbackIp(sourceIp: string | null): boolean;
}

export type SplitPayoutTransportFactory = (
	ctx: SenlyPluginContext,
) => SplitPayoutTransport;

const transportFactories = new Map<
	SplitDestination["type"],
	SplitPayoutTransportFactory
>();

export const registerSplitPayoutTransport = (
	destinationType: SplitDestination["type"],
	factory: SplitPayoutTransportFactory,
): void => {
	transportFactories.set(destinationType, factory);
};

export const resolveSplitPayoutTransport = (
	destinationType: SplitDestination["type"],
	ctx: SenlyPluginContext,
): SplitPayoutTransport => {
	const factory = transportFactories.get(destinationType);
	if (!factory) {
		throw new SenlyError(
			`No split payout transport registered for destination type '${destinationType}'.`,
		);
	}
	return factory(ctx);
};
