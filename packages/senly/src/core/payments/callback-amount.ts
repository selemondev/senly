import { quantizeToShillingMinorUnits } from "./money-scale";

/**
 * Callback amount trust (finding F2).
 *
 * M-Pesa does not sign callbacks — they are authenticated only by a source-IP allowlist.
 * So a "success" callback whose reported amount differs from the amount we requested must
 * never settle: it would record money we may not have actually collected. This mirrors
 * C2B's Invalid-Amount rejection.
 *
 * The comparison is at whole-shilling granularity, which is the only unit M-Pesa can move:
 * `expectedAmount` is internal minor units (may carry sub-shilling precision from VAT or
 * proration), while `reportedAmount` echoes the whole-shilling sum M-Pesa actually
 * collected. We therefore compare the reported amount against the shilling-quantized
 * expectation — the amount M-Pesa was asked to move — so a legitimate settlement of a
 * non-whole-shilling amount is accepted while any genuinely different amount is still
 * rejected. For whole-shilling amounts the quantization is the identity.
 *
 * A "success" callback that omits the amount cannot be verified at this layer, so it must
 * NOT settle: a genuine M-Pesa STK success always carries the collected Amount in its
 * CallbackMetadata, so a missing amount is either a malformed or a forged body. It is
 * treated as unacceptable here — settlement is withheld and the intent is left non-terminal
 * for the authoritative status-poll sweep (which re-queries the provider) to converge.
 * Accepting a missing amount would let an amount-less forged callback settle for the full
 * requested amount with no verification at all — the exact hole this guard exists to close.
 */
export const isCallbackAmountAcceptable = (
	expectedAmount: number,
	reportedAmount: number | undefined,
): boolean =>
	reportedAmount !== undefined &&
	reportedAmount === quantizeToShillingMinorUnits(expectedAmount);
