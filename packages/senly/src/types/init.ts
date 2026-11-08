import type { EmailAdapter } from "@senly/email";
import type { LoggerOptions } from "@senly/logger";
import type { ConnectionOptions } from "bullmq";

import type { SenlyAnyPlugin } from "../plugins/types";
import type { RetentionOptions } from "../retention";
import type { ApiVersion } from "../utils/version";
import type { WebhookAutoDisableOptions } from "../webhooks/endpoint-health";
import type { DBAdapterInstance, KyselyDatabaseType } from "./db/adapter";
import type { SenlyQueueOptions } from "./queues.interface";
import type { RateLimitCategory, RateLimitConfig, RedisClient } from "./redis";
import type { StorageAdapter } from "./storage";

export type SenlyOptions = {
	appName?: string | undefined;

	baseURL?: string | undefined;

	basePath?: string | undefined;

	/**
	 * Headers trusted for the client IP, used by M-Pesa callback checks and rate limits.
	 * @default ["cf-connecting-ip"] in development with the tunnel plugin, [] otherwise
	 */
	trustedIpHeaders?: string[] | undefined;

	/** Browser origins trusted for user-facing requests; the app's base origin is always trusted. */
	trustedOrigins?: string[] | undefined;

	/**
	 * Sliding-window rate limits per client IP.
	 * @default enabled, 60-second windows of read 500, create 200, update 200, delete 100
	 */
	rateLimit?: RateLimitOptions | undefined;

	version?: ApiVersion;
	/** Webhook signing secret; defaults to `SENLY_WEBHOOK_SECRET`. */
	secret?: string | undefined;

	/** Logger options, including a `drain` that receives redacted records. */
	logger?: LoggerOptions | undefined;

	plugins?: readonly SenlyAnyPlugin[] | undefined;

	database?:
		| (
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
				  }
		  )
		| undefined;
	redis: RedisClient;
	/** BullMQ Redis connection; required with REST-only Redis adapters such as Upstash. */
	queueConnection?: ConnectionOptions;
	/** How long each queue keeps completed and failed job data in Redis. */
	queues?: SenlyQueueOptions;

	/** Webhook endpoint auto-disable; defaults to disabling after 120 hours and 10 failed attempts, `false` turns it off. */
	webhooks?: { autoDisable?: WebhookAutoDisableOptions } | undefined;

	/** Days kept before webhook payloads and event data are redacted (default 30) and webhook delivery rows are deleted (default 90). */
	retention?: RetentionOptions | undefined;

	email?: EmailAdapter;

	/** Bucket that stores FILE_DOWNLOADS benefit files. */
	storage?: StorageAdapter | undefined;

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
		  }
		| undefined;

	/** Enables test clocks and the M-PESA simulator; not allowed when NODE_ENV is production. */
	testClocks?: boolean | undefined;

	/** Default IANA time zone for billing periods; `Africa/Nairobi` when unset. */
	billingTimeZone?: string | undefined;

	telemetry?: { enabled?: boolean; debug?: boolean } | undefined;
};

export type RateLimitOptions = {
	enabled?: boolean | undefined;
	limits?: Partial<Record<RateLimitCategory, RateLimitConfig>> | undefined;
};

export interface RuntimePostgresPool {
	connect(): unknown;
}

export interface RuntimeDatabaseDialect {
	createDriver(): unknown;
}

export interface RuntimeDatabaseClient {
	executeQuery?: unknown;
	destroy?: unknown;
}
