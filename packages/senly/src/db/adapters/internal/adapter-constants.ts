import type { TestClockDueEvent } from "@/core/types/context";

export const LINE_TAX_LIMIT_MESSAGE = `each line tax amount must be at most ${Number.MAX_SAFE_INTEGER}`;

export const INVOICE_TOTAL_LIMIT_MESSAGE = `the invoice subtotal, tax, discount, total and amount due must each be at most ${Number.MAX_SAFE_INTEGER}`;

export const INVOICE_LINE_PAGE = 100;

export const SUBSCRIPTION_ITEM_PAGE = 500;

export const WEBHOOK_FAN_OUT_CHUNK = 100;

export const SUPERSEDED_PAYMENT_RECOVERY_MS = 24 * 60 * 60_000;

export const MAX_METER_VALUE = 2_147_483_647;

export const DEFAULT_DUE_DAYS = 7;

export const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const INVOICE_ROUNDING_DESCRIPTION = "Rounding";

export const REFUND_PAGE_SIZE = 500;

export const DUE_RENEWAL_PAGE = 100;

export const PAYMENT_STATUS_CHECK_DELAY_MS = 5 * 60 * 1000;

export const TEST_CLOCK_EVENT_ORDER: readonly TestClockDueEvent["type"][] = [
	"meter_credit_expiry",
	"renewal",
	"reminder",
	"trial_end",
	"resume",
	"incomplete_expiry",
	"dunning",
	"dunning_reminder",
	"invoice_finalize",
	"invoice_reminder",
	"checkout_expiry",
	"payment_status_check",
	"refund_recheck",
	"refund_status_check",
	"refund_transfer_check",
	"payout_status_check",
];
