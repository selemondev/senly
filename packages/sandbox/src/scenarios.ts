export const STK_RESULTS = {
	success: {
		code: 0,
		description: "The service request is processed successfully.",
	},
	insufficient_funds: {
		code: 1,
		description: "The balance is insufficient for the transaction.",
	},
	subscriber_locked: {
		code: 1001,
		description:
			"Unable to lock subscriber, a transaction is already in process for the current subscriber",
	},
	transaction_expired: { code: 1019, description: "Transaction has expired" },
	push_failed: {
		code: 1025,
		description: "An error occurred while sending a push request",
	},
	cancelled: { code: 1032, description: "Request cancelled by user" },
	no_response: { code: 1037, description: "DS timeout user cannot be reached" },
	wrong_pin: {
		code: 2001,
		description: "The initiator information is invalid.",
	},
} as const satisfies Record<string, { code: number; description: string }>;

export type StkResultName = keyof typeof STK_RESULTS;

/** When a prompt settles: at once, after the sandbox's default delay, after a fixed wait, or when a control action answers it (with a timeout). */
export type StkTiming =
	| { kind: "immediate" }
	| { kind: "default" }
	| { kind: "after"; ms: number }
	| { kind: "customer"; timeoutMs: number };

/** How many times the result callback reaches the CallBackURL. */
export type CallbackDelivery = "once" | "twice" | "never";

export const DARAJA_PROMPT_TIMEOUT_MS = 60_000;

export const SLOW_CUSTOMER_MS = 30_000;

export const TEST_PHONE_NUMBERS = [
	{
		phone: "254708000000",
		scenario: "interactive",
		result: "no_response",
		timing: { kind: "customer", timeoutMs: DARAJA_PROMPT_TIMEOUT_MS },
		delivery: "once",
		summary:
			"Waits for a control action (approve, cancel, wrong PIN, timeout); times out with 1037 after 60 seconds.",
	},
	{
		phone: "254708000001",
		scenario: "success",
		result: "success",
		timing: { kind: "immediate" },
		delivery: "once",
		summary: "Paid at once.",
	},
	{
		phone: "254708000002",
		scenario: "insufficient_funds",
		result: "insufficient_funds",
		timing: { kind: "immediate" },
		delivery: "once",
		summary: "The customer has too little money.",
	},
	{
		phone: "254708000003",
		scenario: "no_response",
		result: "no_response",
		timing: { kind: "immediate" },
		delivery: "once",
		summary: "The phone never answers the prompt.",
	},
	{
		phone: "254708000004",
		scenario: "cancelled",
		result: "cancelled",
		timing: { kind: "immediate" },
		delivery: "once",
		summary: "The customer cancels the prompt.",
	},
	{
		phone: "254708000005",
		scenario: "wrong_pin",
		result: "wrong_pin",
		timing: { kind: "immediate" },
		delivery: "once",
		summary: "The customer enters a wrong PIN.",
	},
	{
		phone: "254708000006",
		scenario: "subscriber_locked",
		result: "subscriber_locked",
		timing: { kind: "immediate" },
		delivery: "once",
		summary: "Another payment is already in progress for the customer.",
	},
	{
		phone: "254708000007",
		scenario: "transaction_expired",
		result: "transaction_expired",
		timing: { kind: "immediate" },
		delivery: "once",
		summary: "The prompt expires before the customer acts.",
	},
	{
		phone: "254708000008",
		scenario: "push_failed",
		result: "push_failed",
		timing: { kind: "immediate" },
		delivery: "once",
		summary: "M-PESA fails to send the prompt to the phone.",
	},
	{
		phone: "254708000009",
		scenario: "slow_success",
		result: "success",
		timing: { kind: "after", ms: SLOW_CUSTOMER_MS },
		delivery: "once",
		summary:
			"Paid after 30 seconds; the status query answers 500.001.1001 until then.",
	},
	{
		phone: "254708000010",
		scenario: "duplicate_callback",
		result: "success",
		timing: { kind: "immediate" },
		delivery: "twice",
		summary: "Paid at once; the callback arrives twice.",
	},
	{
		phone: "254708000011",
		scenario: "lost_callback",
		result: "success",
		timing: { kind: "immediate" },
		delivery: "never",
		summary:
			"Paid at once; the callback never arrives, but the status query reports the payment.",
	},
] as const satisfies readonly {
	phone: string;
	scenario: string;
	result: StkResultName;
	timing: StkTiming;
	delivery: CallbackDelivery;
	summary: string;
}[];

export type TestPhoneNumber = (typeof TEST_PHONE_NUMBERS)[number];

export type SandboxScenario = TestPhoneNumber["scenario"];

/** What every number outside the test table does: paid after the sandbox's default delay. */
export const DEFAULT_BEHAVIOUR = {
	scenario: "default",
	result: "success",
	timing: { kind: "default" },
	delivery: "once",
} as const satisfies {
	scenario: string;
	result: StkResultName;
	timing: StkTiming;
	delivery: CallbackDelivery;
};

export type StkBehaviour = TestPhoneNumber | typeof DEFAULT_BEHAVIOUR;

const BY_PHONE: ReadonlyMap<string, TestPhoneNumber> = new Map(
	TEST_PHONE_NUMBERS.map((entry) => [entry.phone, entry]),
);

const BY_SCENARIO: ReadonlyMap<string, TestPhoneNumber> = new Map(
	TEST_PHONE_NUMBERS.map((entry) => [entry.scenario, entry]),
);

export const behaviourForPhone = (phone: string): StkBehaviour =>
	BY_PHONE.get(phone) ?? DEFAULT_BEHAVIOUR;

export const behaviourForScenario = (
	scenario: string,
): TestPhoneNumber | undefined => BY_SCENARIO.get(scenario);
