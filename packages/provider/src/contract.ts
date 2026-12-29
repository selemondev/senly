import type { Currency, Money } from "@senly/shared";

import type { SplitPayoutFactory } from "./payments/splits";

export type { Currency, Money } from "@senly/shared";
export type PaymentMoney = Money<Currency>;
export type ProviderMode = "test" | "live";
export type CheckoutExperience = "default" | "provider";
export interface CheckoutOptions<
	E extends CheckoutExperience = CheckoutExperience,
> {
	readonly experience: E;
}

export type PromptOutcome =
	| "success"
	| "insufficient_funds"
	| "no_response"
	| "cancelled"
	| "wrong_pin";

export interface PromptSimulation {
	readonly refundFailures?: PromptSimulation["failures"];
	readonly payoutFailures?: PromptSimulation["failures"];
	readonly refundStep?: Readonly<Partial<Record<Currency, number>>>;
	readonly outcome: (payer: string) => PromptOutcome;
	readonly failures: Readonly<
		Record<Exclude<PromptOutcome, "success">, string>
	>;
	readonly transfer?: {
		readonly accepted: string;
		readonly invalidAccount: string;
		readonly invalidAmount: string;
		readonly closedAccount?: string;
	};
}

export type PaymentMethod = {
	readonly name: string;
	readonly network?: string;
	readonly asset?: string;
	readonly type: string;
	readonly refundable?: boolean;
	readonly currencies: readonly [Currency, ...Currency[]];
	readonly minimumAmount?: Readonly<Partial<Record<Currency, number>>>;
	readonly maximumAmount?: Readonly<Partial<Record<Currency, number>>>;
	readonly amountStep?: Readonly<Partial<Record<Currency, number>>>;
} & (
	| {
			readonly flow: "PUSH_PROMPT";
			readonly normalizePhone?: (value: string) => string | null;
			readonly decimals?: never;
			/** Currency for a phone confirmation when this prompt supports several currencies. */
			readonly confirmationCurrency?: Currency;
			readonly simulation?: PromptSimulation;
	  }
	| ({
			readonly normalizePhone?: never;
			readonly confirmationCurrency?: never;
			readonly simulation?: never;
	  } & (
			| { readonly flow: "HOSTED" | "POPUP"; readonly decimals?: never }
			| { readonly flow: "PAYER_TRANSFER"; readonly decimals?: number }
	  ))
);

export type PaymentMethods = Readonly<Record<string, PaymentMethod>>;

export type PopupAction = {
	type: "popup";
	accessCode: string;
};

export type TransferAction =
	| {
			type: "pay_with_reference";
			network: string;
			account: string;
			reference: string;
			money: PaymentMoney;
			expiresAt: Date;
	  }
	| {
			type: "send_transfer";
			network: string;
			asset: string;
			recipient: string;
			reference?: string;
			money: PaymentMoney;
			expiresAt: Date;
	  };

export type PaymentAction =
	| { type: "approve_on_phone"; expiresAt: Date }
	| { type: "redirect"; url: string }
	| PopupAction
	| TransferAction
	| { type: "processing" };

export interface OperationInput {
	readonly reference: string;
	readonly idempotencyKey: string;
	readonly money: PaymentMoney;
}

export interface SendInput<
	Method extends string = string,
> extends OperationInput {
	readonly method: Method;
	readonly payer: {
		readonly email?: string;
		readonly phone?: string;
		readonly address?: string;
	};
}

export type CheckoutInput = Omit<SendInput, "method"> & {
	readonly method?: never;
};

export type CollectInput<Method extends string = string> = (
	| SendInput<Method>
	| CheckoutInput
) & {
	/** Channels to forward to checkout for this payment and currency. */
	readonly channel: readonly Method[];
};

export interface QueryInput {
	readonly reference: string;
	readonly providerReference: string | null;
	readonly evidence?: readonly string[];
}

export type StartResult<Action extends object = object> =
	| ({ type: "started"; providerReference: string; evidence?: string } & Action)
	| { type: "refused"; providerCode: string }
	| { type: "not_sent"; reason: "request_not_sent" }
	| { type: "outcome_unknown" };

export type SendResult = StartResult<{
	nextAction: Exclude<PaymentAction, TransferAction>;
}>;

export interface Receipt {
	readonly transactionId: string;
	readonly account: string;
	readonly money: PaymentMoney;
	readonly occurredAt: Date;
}

export interface PaymentProof {
	readonly reference: string;
	readonly refundable?: boolean;
	readonly providerReference: string;
	readonly account: string;
	readonly money: PaymentMoney;
	readonly channel?: string;
	readonly destination?: string;
	readonly originalTransactionId?: string;
}

export type QueryResult =
	| {
			status: "review";
			reason:
				| "incomplete_evidence"
				| "conflicting_evidence"
				| "payment_mismatch";
	  }
	| ({ status: "succeeded" } & Receipt & PaymentProof)
	| { status: "pending" | "not_found" }
	| ({ status: "failed"; providerCode: string } & PaymentProof)
	| ({ status: "confirmed_without_receipt"; observedAt: Date } & PaymentProof);

export type PayerResult =
	| { type: "ready"; payer: SendInput["payer"] }
	| { type: "needs_input"; field: keyof SendInput["payer"] }
	| { type: "refused"; providerCode: string };

export type TransferFact = Omit<Receipt, "money"> & {
	/** Unique across transfers within a single transaction. */
	readonly receipt: string;
	readonly value: {
		readonly baseUnits: bigint;
		readonly decimals: number;
		readonly currency: Currency;
	};
	type: "transfer";
	trust: "seen" | "final";
	payer?: string | null;
	matchKeys?: readonly string[];
	origin?: {
		source: number;
		sources: number;
		blockId: string;
		eventIndex?: number;
		id?: string;
	} | null;
	finality?: { reached: bigint; target: bigint };
	network: string;
	asset: string;
	reference: string | null;
};

export type FinalTransfer = TransferFact & { trust: "final" };

export type ProviderFact =
	| {
			type: "balance";
			account: string;
			name?: string;
			asOf: Date;
			money: PaymentMoney;
	  }
	| {
			type: "attempt_hint" | "refund_hint" | "payout_hint";
			providerReference: string;
	  }
	| TransferFact
	| (Receipt & { type: "external_reversal"; originalTransactionId: string });

export interface Collection<Input> {
	send(input: Input, signal: AbortSignal): Promise<SendResult>;
	query(input: QueryInput, signal: AbortSignal): Promise<QueryResult>;
}

export type CollectPort<Method extends string = string> = Collection<
	CollectInput<Method>
>;

export type LookupResult =
	| { status: "pending" | "final"; transfers: readonly TransferFact[] }
	| { status: "not_found" }
	| { status: "failed"; providerCode: string };

export interface ObservePort<Method extends string = string> {
	head?(
		method: Method,
		signal: AbortSignal,
	): Promise<{ cursor: string; latestTime: Date | null }>;
	lookup?(
		input: { method: Method; transactionId: string },
		signal: AbortSignal,
	): Promise<LookupResult>;
	prepare(
		input: SendInput<Method>,
		signal: AbortSignal,
	): Promise<TransferAction>;
	scan(
		input: {
			cursor: string | null;
			method: Method;
			upTo?: string;
			pending?: readonly string[];
		},
		signal: AbortSignal,
	): Promise<{
		cursor: string;
		dropped?: readonly string[];
		transfers: readonly TransferFact[];
	}>;
}

export interface OutboundPort<
	T extends OperationInput,
	Q extends QueryInput = QueryInput,
> {
	send(input: T, signal: AbortSignal): Promise<StartResult>;
	query(input: Q, signal: AbortSignal): Promise<QueryResult>;
}

export type RefundInput = OperationInput & {
	originalTransactionId: string;
	destination?: string;
};
export type RefundQueryInput = QueryInput & {
	readonly originalTransactionId?: string;
};
export interface RefundPort extends OutboundPort<
	RefundInput,
	RefundQueryInput
> {
	/** Refund increments in minor units by currency. Each currency defaults to one minor unit. */
	readonly amountStep?: Readonly<Partial<Record<Currency, number>>>;
}
export type PayoutInput = OperationInput & { destination: string };

export interface PayoutSettings {
	readonly currencies: readonly Currency[];
	readonly rules?: Readonly<
		Partial<
			Record<
				Currency,
				{
					readonly step: number;
					readonly min: number;
					readonly max: number;
				}
			>
		>
	>;
	normalizeRecipient?(value: string): string | null;
	readonly splitPayout?: SplitPayoutFactory;
}

export type PayoutPort = OutboundPort<PayoutInput> &
	(PayoutSettings | { readonly [K in keyof PayoutSettings]?: never });

export interface ProviderOperations<Input = SendInput | CheckoutInput> {
	collect?: Collection<Input>;
	observe?: ObservePort;
	refund?: RefundPort;
	payout?: PayoutPort;
}

type MethodsFor<M extends PaymentMethods, F extends PaymentMethod["flow"]> = {
	[K in keyof M]: M[K]["flow"] extends F ? K : never;
}[keyof M] &
	string;

type TransferIds<M extends PaymentMethods> = MethodsFor<M, "PAYER_TRANSFER">;
type CollectIds<M extends PaymentMethods> = Exclude<
	keyof M & string,
	TransferIds<M>
>;

export type RequiredOperations<M extends PaymentMethods> = Pick<
	ProviderOperations,
	"refund" | "payout"
> &
	([CollectIds<M>] extends [never]
		? { collect?: never }
		: { collect: CollectPort<CollectIds<M>> }) &
	([TransferIds<M>] extends [never]
		? { observe?: never }
		: { observe: ObservePort<TransferIds<M>> });
