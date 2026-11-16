export type DarajaResultContext = "stk" | "b2c" | "reversal" | "other";

const STK_RESULTS: Readonly<Record<string, string>> = {
	"0": "The payment succeeded.",
	"1": "The customer's M-PESA balance was too low.",
	"2": "M-PESA rejected the amount.",
	"3": "M-PESA rejected the amount.",
	"4": "The customer reached an M-PESA daily limit.",
	"8": "The payment would take the account past its maximum balance.",
	"17": "M-PESA reported an internal error.",
	"1001":
		"Another M-PESA transaction was already in progress for this customer.",
	"1019": "The prompt expired before the customer answered.",
	"1025": "M-PESA could not send the prompt to the phone.",
	"1032": "The customer cancelled the prompt.",
	"1037":
		"The prompt timed out because the customer's phone could not be reached.",
	"2001": "The customer entered the wrong PIN.",
	"2028": "This shortcode is not set up for this request.",
	"8006": "The customer's M-PESA PIN is locked.",
};

const B2C_RESULTS: Readonly<Record<string, string>> = {
	"0": "The payout was paid.",
	"1": "The M-PESA float balance was too low for this payout.",
	"2": "M-PESA rejected the payout amount.",
	"3": "M-PESA rejected the payout amount.",
	"4": "The payout went over an M-PESA limit.",
	"8": "The payout went over an M-PESA limit.",
	"11": "M-PESA did not accept the payout request.",
	"21": "M-PESA rejected the initiator.",
	"2001": "M-PESA rejected the initiator name or credential.",
	"2006": "M-PESA did not accept the payout request.",
	"2028": "M-PESA did not accept the payout request.",
	"2040": "The recipient cannot receive this payout.",
	"8006": "The security credential is locked.",
	"500.002.1001": "M-PESA treated this payout as a duplicate transaction.",
};

const REVERSAL_RESULTS: Readonly<Record<string, string>> = {
	"0": "The reversal succeeded.",
	"1": "The M-PESA balance was too low for this reversal.",
	"11": "M-PESA did not accept the reversal.",
	"21": "M-PESA rejected the initiator.",
	"2001": "M-PESA rejected the initiator name or credential.",
	"2006": "M-PESA did not accept the reversal.",
	"2028": "M-PESA did not accept the reversal.",
	"8006": "The security credential is locked.",
	R000001: "The refund is larger than what remains refundable.",
	R000002: "M-PESA could not find the transaction to reverse.",
};

const MAPS: Readonly<
	Record<DarajaResultContext, Readonly<Record<string, string>>>
> = {
	stk: STK_RESULTS,
	b2c: B2C_RESULTS,
	reversal: REVERSAL_RESULTS,
	other: {
		"0": "M-PESA reported success.",
	},
};

export const darajaResultMeaning = (
	context: DarajaResultContext,
	code: string | null,
): string | null => {
	if (code === null) return null;
	const map = MAPS[context];
	return Object.hasOwn(map, code) ? (map[code] ?? null) : null;
};

export const callbackResultContext = (kind: string): DarajaResultContext => {
	switch (kind) {
		case "stk":
			return "stk";
		case "b2c_result":
			return "b2c";
		case "reversal":
			return "reversal";
		default:
			return "other";
	}
};
