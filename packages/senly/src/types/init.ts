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
	appName?: string | undefined;

	baseURL?: string | undefined;

	basePath?: string | undefined;

	/**
	 * Headers trusted for the client IP; M-Pesa callbacks are refused unless one resolves to a Safaricom address, and rate limits count per IP.
	 * @default ["cf-connecting-ip"] in development with the tunnel plugin, [] otherwise
	 */
	trustedIpHeaders?: string[] | undefined;

	/** Browser origins trusted for user-facing requests; the app's base origin is always trusted. */
	trustedOrigins?: string[] | undefined;

	/**
	 * Sliding-window limits per client IP; calls without a `request` and provider callbacks are never limited.
	 * @default enabled, 60-second windows of read 500, create 200, update 200, delete 100
	 */
	rateLimit?: RateLimitOptions | undefined;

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

	email?: EmailAdapter;

	/** Your bucket for FILE_DOWNLOADS benefits, served through short-lived signed URLs; without it file downloads fail loudly. */
	storage?: StorageAdapter | undefined;

	tax?:
		| {
				/** VAT basis per your KRA registration; only `"cash"` is supported and init rejects `"accrual"`. @default "cash" */
				vatBasis?: "cash" | "accrual";
		  }
		| undefined;

	/** Turns on test clocks and the M-PESA simulator for clocked customers; startup throws when NODE_ENV is production. */
	testClocks?: boolean | undefined;

	/** Anonymous usage telemetry; also off with DO_NOT_TRACK=1 or SENLY_TELEMETRY=0. */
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
