import type { EmailAdapter } from "@senly/email";
import type { LoggerOptions } from "@senly/logger";
import type { ConnectionOptions } from "bullmq";

import type { SenlyAnyPlugin } from "../plugins/types";
import type { ApiVersion } from "../utils/version";
import type { DBAdapterInstance, KyselyDatabaseType } from "./db/adapter";
import type { SenlyQueueOptions } from "./queues.interface";
import type { RateLimitCategory, RateLimitConfig, RedisClient } from "./redis";
import type { StorageAdapter } from "./storage";

export type SenlyOptions = {
	/** @default "Senly" */
	appName?: string | undefined;

	/** Root URL of your app server; falls back to `process.env.SENLY_URL`. */
	baseURL?: string | undefined;

	/** Path where the Senly routes are mounted. @default "/api/billing" */
	basePath?: string | undefined;

	/**
	 * Headers trusted for the client IP; M-Pesa callbacks are refused unless one resolves to a Safaricom address, and rate limits count per IP.
	 * @default ["cf-connecting-ip", "x-senly-client-ip"] in development, [] in production
	 */
	trustedIpHeaders?: string[] | undefined;

	/** Browser origins trusted for user-facing requests; the app's base origin is always trusted. */
	trustedOrigins?: string[] | undefined;

	/**
	 * Sliding-window limits per client IP; calls without a `request` and provider callbacks are never limited.
	 * @default enabled, 60-second windows of read 500, create 200, update 200, delete 100, billing 50
	 */
	rateLimit?: RateLimitOptions | undefined;

	/** API version pinning. @default "2026-08-27" */
	version?: ApiVersion;
	/** Signs webhooks; falls back to `SENLY_WEBHOOK_SECRET`, and setting both throws. Generate one with `openssl rand -hex 32`. */
	secret?: string | undefined;

	/** Logger config; `drain` ships redacted records best-effort and never creates durable audit or payment records. */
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
	/** BullMQ Redis connection; reused from an ioredis `redis`, required with REST-only adapters such as Upstash. */
	queueConnection?: ConnectionOptions;
	/** How long job data stays in Redis per queue; retries, concurrency and rate limits are managed internally. */
	queues?: SenlyQueueOptions;

	/** Email adapter for invoices, receipts and subscription emails, e.g. `resendAdapter` from `@senly/email/resend-adapter`. @see https://senly.app/docs/email/adapters */
	email?: EmailAdapter;

	/** Your bucket for FILE_DOWNLOADS benefits, served through short-lived signed URLs; without it file downloads fail loudly. */
	storage?: StorageAdapter | undefined;

	telemetry?:
		| {
				/** @default false */
				enabled?: boolean;
				/** @default false */
				debug?: boolean;
		  }
		| undefined;

	tax?:
		| {
				/** VAT basis per your KRA registration; only `"cash"` is supported and init rejects `"accrual"`. @default "cash" */
				vatBasis?: "cash" | "accrual";
		  }
		| undefined;
};

export type RateLimitOptions = {
	/** `false` turns rate limiting off. @default true */
	enabled?: boolean | undefined;
	/** Per-category overrides; categories left out keep their defaults. */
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
