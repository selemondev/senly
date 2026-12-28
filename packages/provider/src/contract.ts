import type { Currency, Money } from "@senly/shared";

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
	readonly decimals?: number;
	readonly type: string;
	readonly currencies: readonly [Currency, ...Currency[]];
	readonly minimumAmount?: Readonly<Partial<Record<Currency, number>>>;
	readonly maximumAmount?: Readonly<Partial<Record<Currency, number>>>;
	/** Convert local mobile numbers to E.164 for a phone prompt. */
	readonly normalizePhone?: (value: string) => string | null;
	readonly amountStep?: Readonly<Partial<Record<Currency, number>>>;
} & (
	| {
			readonly flow: "PUSH_PROMPT";
			/** Currency for a phone confirmation when this prompt supports several currencies. */
			readonly confirmationCurrency?: Currency;
			readonly simulation?: PromptSimulation;
	  }
	| {
			readonly flow: "HOSTED" | "POPUP" | "PAYER_TRANSFER";
			readonly confirmationCurrency?: never;
			readonly simulation?: never;
	  }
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
	| ({ kind: "started"; providerReference: string; evidence?: string } & Action)
	| { kind: "refused"; providerCode: string }
	| { kind: "not_sent"; reason: "request_not_sent" }
	| { kind: "outcome_unknown" };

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
	readonly providerReference: string;
	readonly account: string;
	readonly money: PaymentMoney;
	readonly channel?: string;
	readonly destination?: string;
	readonly originalTransactionId?: string;
}

export type QueryResult =
	| { status: "review"; reason: "incomplete_evidence" | "conflicting_evidence" }
	| ({ status: "succeeded" } & Receipt & PaymentProof)
	| { status: "pending" | "not_found" }
	| ({ status: "failed"; providerCode: string } & PaymentProof)
	| ({ status: "confirmed_without_receipt"; observedAt: Date } & PaymentProof);

export type PayerResult =
	| { kind: "ready"; payer: SendInput["payer"] }
	| { kind: "needs_input"; field: keyof SendInput["payer"] }
	| { kind: "refused"; providerCode: string };

export type TransferFact = Omit<Receipt, "money"> & {
	/** Unique across transfers within a single transaction. */
	readonly receipt: string;
	readonly value: {
		readonly baseUnits: bigint;
		readonly decimals: number;
		readonly currency: Currency;
	};
	kind: "transfer";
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
			kind: "balance";
			account: string;
			name?: string;
			asOf: Date;
			money: PaymentMoney;
	  }
	| {
			kind: "attempt_hint" | "refund_hint" | "payout_hint";
			providerReference: string;
	  }
	| TransferFact
	| (Receipt & { kind: "external_reversal"; originalTransactionId: string });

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

export interface OutboundPort<T extends OperationInput> {
	send(input: T, signal: AbortSignal): Promise<StartResult>;
	query(input: QueryInput, signal: AbortSignal): Promise<QueryResult>;
}

export type RefundInput = OperationInput & {
	originalTransactionId: string;
	destination?: string;
};
export interface RefundPort extends OutboundPort<RefundInput> {
	/** Refund increments in minor units by currency. Each currency defaults to one minor unit. */
	readonly amountStep?: Readonly<Partial<Record<Currency, number>>>;
}
export type PayoutInput = OperationInput & { destination: string };

export interface ProviderOperations<Input = SendInput | CheckoutInput> {
	collect?: Collection<Input>;
	observe?: ObservePort;
	refund?: RefundPort;
	payout?: OutboundPort<PayoutInput>;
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
