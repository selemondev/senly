import type { EmailAdapter } from "@senly/email";
import type { LoggerOptions } from "@senly/logger";
import type { ProviderMode, ProviderRegistrations } from "@senly/provider";
import type { Currency, Money } from "@senly/shared";
import type { ConnectionOptions } from "bullmq";

import type { EmailWriters } from "../emails/writers";
import type { WriterName } from "../notifications/writers";
import type { SenlyAnyPlugin } from "../plugins/types";
import type { RetentionOptions } from "../retention";
import type { SmsRegistration } from "../sms/sender";
import type { SmsType, SmsWriters } from "../sms/writers";
import type { SenlyTracingOptions } from "../tracing";
import type { ApiVersion } from "../utils/version";
import type { WebhookAutoDisableOptions } from "../webhooks/endpoint-health";
import type { DBAdapterInstance, KyselyDatabaseType } from "./db/adapter";
import type { SenlyQueueOptions } from "./queues.interface";
import type { RateLimitCategory, RateLimitConfig, RedisClient } from "./redis";
import type { StorageAdapter } from "./storage";

export type SenlyOptions = {
	/** Register providers by ID in an array or give each account a stable name. */
	providers?: ProviderRegistrations;
	/** Use test or live credentials for registered providers. Defaults to test. */
	mode?: ProviderMode;
	appName?: string | undefined;

	baseURL?: string | undefined;

	basePath?: string | undefined;

	/**
	 * Headers trusted for the client IP, used by provider callback checks and rate limits.
	 * @default ["cf-connecting-ip"] in development with the tunnel plugin, [] otherwise
	 */
	trustedIpHeaders?: string[] | undefined;

	/**
	 * Uses the connection's remote address as the client IP when no trusted header carries one. Set only when the server is reached without a proxy.
	 * @default false
	 */
	trustSocketAddress?: boolean | undefined;

	/** Browser origins trusted for user-facing requests; the app's base origin is always trusted. */
	trustedOrigins?: string[] | undefined;

	/**
	 * Sliding-window rate limits per client IP.
	 * @default enabled, 60-second windows of read 500, create 200, update 200, delete 100
	 */
	rateLimit?: RateLimitOptions | undefined;

	version: ApiVersion;

	/** Logger options, including a `drain` that receives redacted records. */
	logger?: LoggerOptions | undefined;

	plugins?: readonly SenlyAnyPlugin[] | undefined;

	/**
	 * Milliseconds a plugin lifecycle hook may run before it is logged as timed out and the next hook starts. The unfinished hook is not cancelled.
	 * @default 30000
	 */
	pluginHookTimeoutMs?: number | undefined;

	database:
		| RuntimePostgresPool
		| RuntimeDatabaseDialect
		| DBAdapterInstance
		| {
				dialect: RuntimeDatabaseDialect;
				type: KyselyDatabaseType;
				casing?: "snake" | "camel";
				transaction?: boolean;
		  }
		| {
				db: RuntimeDatabaseClient;
				type: KyselyDatabaseType;
				casing?: "snake" | "camel";
				transaction?: boolean;
		  };
	redis: RedisClient;
	/** BullMQ Redis connection; required with REST-only Redis adapters such as Upstash. */
	queueConnection?: ConnectionOptions;
	/** How long each queue keeps completed and failed job data in Redis. */
	queues?: SenlyQueueOptions;

	webhooks?:
		| {
				/** Disable after 120 hours and 10 failed attempts by default. Set false to turn off. */
				autoDisable?: WebhookAutoDisableOptions;
				/** Maximum time to wait for the HTTP response, in milliseconds (default 10000). */
				timeoutMs?: number;
				/** Operations inbox for first failure and automatic disable alerts. Requires email. */
				alertEmail?: string;
				/** An imported Ed25519 private CryptoKey for dual v1 and v2a signing. */
				ed25519?: CryptoKey;
		  }
		| undefined;

	/** Days kept before webhook payloads and event data are redacted (default 30), webhook delivery rows are deleted (default 90), provider callback log rows are deleted (default 90) and wallet address payers are removed after final status (default 180, or false to disable). */
	retention?: RetentionOptions | undefined;

	/** Required to finalize mobile money renewals with a balance due. */
	email?: EmailAdapter;

	/** Writers that replace the default subject, HTML and text of customer emails, by email type. */
	emailWriters?: EmailWriters<WriterName> | undefined;
	sms?: SmsRegistration | undefined;
	smsWriters?: SmsWriters<SmsType> | undefined;

	/** Bucket that stores FILE_DOWNLOADS benefit files. */
	storage?: StorageAdapter | undefined;

	/** How many discounts one checkout session or subscription carries and how they combine. */
	discounts?:
		| {
				/** Most discounts a checkout session or subscription can carry; a whole number from 1 to 10. @default 1 */
				maxStacked?: number;
				/** `"add"` applies every discount in order, each to what the earlier ones left; `"largest"` applies only the discount that takes the most off. @default "add" */
				stacking?: "add" | "largest";
		  }
		| undefined;

	tax?:
		| {
				/** VAT basis from the KRA registration; only `"cash"` is supported. @default "cash" */
				vatBasis?: "cash" | "accrual";
		  }
		| undefined;

	metering?:
		| {
				/** Lets one customer hold several live subscriptions that bill the same meter, each billing all of the customer's usage. @default false */
				allowSharedMeterSubscriptions?: boolean;
				/** Minutes after a period ends during which usage dated in that period is still accepted and the renewal invoice waits; whole minutes from 0 to 4320. @default 60 */
				finalizationGraceMinutes?: number;
		  }
		| undefined;

	invoices?:
		| {
				/** Prefix of the sequential number an invoice gets at finalize, such as `INV-000001`; 1 to 12 uppercase letters, digits or hyphens. @default "INV-" */
				numberPrefix?: string;
				/** Business details printed at the top of invoice and receipt PDFs. @default { name: appName } */
				seller?: InvoiceSeller;
				/** Whether an open invoice accepts payments smaller than its amount due; an invoice's own `partial_payments` wins. @default "allowed" */
				partialPayments?: "allowed" | "disallowed";
				/** Smallest partial payment per currency. Defaults to one payment increment. Customers can pay a smaller final balance in full. */
				minimumPartialPayment?: readonly Money<Currency>[];
				/** Whether issuing a credit note emails the customer its amount, reason and a link to the PDF. @default true */
				creditNoteEmail?: boolean;
		  }
		| undefined;

	/** Payout fees, limits and authorization. */
	payouts?:
		| {
				/** Provider fee in minor units of the payout currency. Senly books this nonnegative integer to PROVIDER_FEES on success. @default no fee is booked */
				fee?: (amount: Money<Currency>) => number;
				/** Largest single payout per currency as `{ amount, currency }` entries, one per currency; a larger request fails with PAYOUT_AMOUNT_ABOVE_LIMIT. @default no limit */
				maxAmount?: readonly Money<Currency>[];
				/** Largest total of payouts created in a rolling 24 hours per currency as `{ amount, currency }` entries, one per currency; a request over it fails with PAYOUT_DAILY_LIMIT_EXCEEDED. @default no limit */
				dailyLimit?: readonly Money<Currency>[];
				/** Runs before a payout is created, processed or canceled; a falsy result fails the request with PAYOUT_NOT_AUTHORIZED. */
				authorize?: (request: {
					action: "create" | "process" | "cancel";
					customerId: string;
					amount: Money<Currency>;
					payoutId?: string;
					actor: { type: string; id: string | null };
				}) => boolean | Promise<boolean>;
		  }
		| undefined;

	/** Screens a chain address before Senly sends value to it; a `review` verdict, a throw or no answer within 5 s holds the refund for operator approval. @default no screening */
	screenTransfer?:
		| ((
				input: ScreenTransferInput,
				signal: AbortSignal,
		  ) => ScreenTransferVerdict | Promise<ScreenTransferVerdict>)
		| undefined;

	/** Enables test clocks and simulated payments outside production. */
	testClocks?: boolean | undefined;

	/** Default IANA time zone for billing periods; `Africa/Nairobi` when unset. */
	billingTimeZone?: string | undefined;

	customerPortal?: {
		planChanges: readonly {
			fromPriceId: string;
			toPriceId: string;
			applyAt: "now" | "period_end";
		}[];
	};

	/** Lead times for trial-ending and renewal reminders. */
	subscriptions?:
		| {
				/** Days before a trial ends to send `subscription.trial_will_end` and the trial-ending email; 0.5 to 30, fractions of a day count (0.5 is 12 hours); defaults to 3. */
				trialWillEndDays?: number;
				/** Days before an automatic renewal to send `invoice.upcoming` and its email; 0.5 to 30, fractions of a day count; `false` turns it off; defaults to 3. */
				upcomingRenewalDays?: number | false;
		  }
		| undefined;

	/** Limits payment prompts to 1–20 per link and 1–10 per phone over 10–1440 whole minutes. Defaults to 5 per link and 3 per phone over 60 minutes. */
	promptLimits?:
		| {
				perPaymentLink?: number;
				perPhone?: number;
				windowMinutes?: number;
		  }
		| undefined;

	/** Mobile money renewal reminders and unpaid subscription settings. Only the customer can request a payment prompt. */
	dunning?:
		| {
				/** Whole days between renewal reminder checkpoints. The final interval precedes endAction. Accepts 1 to 8 entries from 1 to 30. Defaults to [1, 3, 5, 7]. */
				retryDelaysDays?: number[];
				/** Local hours for sending mobile money reminder emails, end exclusive; defaults to { start: 8, end: 20 }. */
				retryHours?: { start: number; end: number };
				/** Minutes over which reminders are spread at the window opening; defaults to 60. */
				spreadMinutes?: number;
				/** Paydays of the month for reminders after an insufficient-funds failure; defaults to { fromDay: 25, toDay: 5 }, false disables the shift. */
				paydayWindow?: { fromDay: number; toDay: number } | false;
				/** Dunning emails to send; paymentFailed, retryUpcoming (24-hour lead) and unpaid default to on. */
				emails?: {
					paymentFailed?: boolean;
					retryUpcoming?: boolean | { leadHours: number };
					unpaid?: boolean;
				};
				/** Reminder days around the invoice due date and the uncollectible cutoff; defaults to [-3, 0, 3] and 7. */
				invoiceReminders?: {
					offsetsDays?: number[];
					uncollectibleAfterDays?: number;
				};
				/** If the invoice remains unpaid at the end of the schedule, `UNPAID` marks the subscription UNPAID, `CANCEL` cancels it and marks its open invoice uncollectible, `PAST_DUE` leaves it PAST_DUE with no further reminders; defaults to `UNPAID`. */
				endAction?: "UNPAID" | "CANCEL" | "PAST_DUE";
		  }
		| undefined;

	telemetry?: { enabled?: boolean; debug?: boolean } | undefined;

	/** OpenTelemetry spans around routes, queue jobs and provider calls when `@opentelemetry/api` is installed. */
	tracing?: SenlyTracingOptions | undefined;

	/** WalletConnect project id exposed on browser-transport payment options; falls back to `SENLY_WALLETCONNECT_PROJECT_ID`. */
	walletConnectProjectId?: string | undefined;
};

/** The address Senly asks `screenTransfer` to screen. */
export type ScreenTransferInput = {
	kind: "refund_destination";
	network: string;
	assetId: string;
	address: string;
	paymentIntentId: string;
};

/** `clear` lets the transfer proceed; `review` holds it for operator approval. */
export type ScreenTransferVerdict = "clear" | "review";

export type InvoiceSeller = {
	name: string;
	/** Address lines, printed one per line. */
	address?: readonly string[] | undefined;
	/** KRA PIN, printed as "PIN". */
	taxPin?: string | undefined;
	email?: string | undefined;
	phone?: string | undefined;
};

export type PromotionCodeFailureLimits = {
	perClient?: number | undefined;
	perPaymentLink?: number | undefined;
};

export type RateLimitOptions = {
	enabled?: boolean | undefined;
	limits?: Partial<Record<RateLimitCategory, RateLimitConfig>> | undefined;
	/** Failed promotion-code attempts allowed in any 10 minutes per client IP (default 15) and per payment link (default 50). */
	promotionCodeFailures?: PromotionCodeFailureLimits | undefined;
};

export interface RuntimePostgresPool {
	// STRUCTURAL: duck-type contract for any pg-compatible pool whose connect() returns a driver-specific client without importing pg types.
	connect(): unknown;
}

export interface RuntimeDatabaseDialect {
	// STRUCTURAL: duck-type contract for any Kysely-compatible dialect whose createDriver() returns a driver-specific instance without importing kysely types.
	createDriver(): unknown;
}

export interface RuntimeDatabaseClient {
	executeQuery?: unknown;
	destroy?: unknown;
}
