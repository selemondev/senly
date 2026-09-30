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
	/**
	 * The name of the application.
	 *
	 * process.env.APP_NAME
	 *
	 * @default "Senly"
	 */
	appName?: string | undefined;

	/**
	 * Base URL for Senly. This is the root URL where your application server is hosted.
	 * If not explicitly set, the system will check the following environment variable: process.env.SENLY_URL
	 */
	baseURL?: string | undefined;

	/**
	 * Base path for Senly endpoints. This is the path where the Senly routes are mounted.
	 * @default "/api/billing"
	 */
	basePath?: string | undefined;

	/**
	 * Trusted headers for resolving the client IP, used by the callback source IP
	 * allowlist and to give each HTTP caller its own rate-limit bucket. In
	 * production, set the exact header your ingress controls.
	 *
	 * M-Pesa callbacks (STK results, C2B validation and confirmation) are refused
	 * unless their source IP resolves through one of these headers and is a
	 * Safaricom address. Setting `DARAJA_CALLBACK_TOKEN_SECRET` additionally signs
	 * each STK callback URL.
	 *
	 * In development, `cf-connecting-ip` comes first because Cloudflare overwrites it
	 * at its edge, so a caller reaching a dev tunnel cannot spoof it; local requests
	 * without it fall back to `x-senly-client-ip`.
	 *
	 * @default ["cf-connecting-ip", "x-senly-client-ip"] in development, [] in production
	 */
	trustedIpHeaders?: string[] | undefined;

	/**
	 * Trusted browser origins for user-facing HTTP requests.
	 * The app base origin is always trusted automatically when available.
	 */
	trustedOrigins?: string[] | undefined;

	/**
	 * Sliding-window rate limits for HTTP requests, counted per client IP (IPv6 per
	 * /64). The IP comes from `trustedIpHeaders`; without one, every caller shares a
	 * single bucket per category. Calls made without a `request`, such as plain
	 * `senly.api.*` calls, are not limited; forwarding a `request` counts it per IP.
	 * Provider callbacks are never limited.
	 *
	 * ```ts
	 * createSenly({
	 *   trustedIpHeaders: ["x-real-ip"],
	 *   rateLimit: { limits: { create: { maxRequests: 50, windowSeconds: 60 } } },
	 * });
	 * ```
	 *
	 * @default enabled, 60-second windows of read 500, create 200, update 200, delete 100, billing 50
	 */
	rateLimit?: RateLimitOptions | undefined;

	/**
	 * API version pinning.
	 *
	 * @default "2026-08-27"
	 */
	version?: ApiVersion;
	/**
	 * The secret used to sign webhooks. Falls back to the `SENLY_WEBHOOK_SECRET` or
	 * `WEBHOOK_SECRET` environment variable, and throws if neither is set.
	 * @example
	 * ```bash
	 * openssl rand -hex 32
	 * ```
	 */
	secret?: string | undefined;

	/**
	 * Runtime logger configuration. `logger.drain` sends redacted records to external
	 * observability systems and `logger.sampling` controls which records reach it.
	 *
	 * Best-effort only: it never creates durable audit, payment, ledger, idempotency,
	 * or webhook delivery records.
	 */
	logger?: LoggerOptions | undefined;

	/**
	 * Optional Senly plugins.
	 */
	plugins?: readonly SenlyAnyPlugin[] | undefined;

	/**
	 * Database configuration
	 */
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
	/**
	 * Explicit BullMQ-compatible Redis connection. Reused automatically when `redis`
	 * is the ioredis adapter; required with REST-only adapters (e.g. Upstash), where
	 * startup fails rather than silently connecting BullMQ to localhost.
	 */
	queueConnection?: ConnectionOptions;
	/**
	 * Background queue retention policies.
	 * Controls how long job data stays in Redis per queue.
	 *
	 * Retry behavior, concurrency, and rate limits are
	 * managed internally per service and not configurable.
	 *
	 * ```ts
	 * createSenly({
	 *   queue: {
	 *     webhook: {
	 *       ttl: { completed: 3600, failed: 14 * 86400 },
	 *       max: { completed: 10_000, failed: 100_000 },
	 *     },
	 *     payment: { ttl: { failed: 30 * 86400 } },
	 *     email:   { ttl: { completed: 3600 } },
	 *   },
	 * });
	 * ```
	 */
	queues?: SenlyQueueOptions;

	/**
	 * Email adapter for invoices, receipts, and subscription lifecycle emails. Each
	 * adapter takes provider credentials plus shared `from` and `brand` metadata, and
	 * fails fast when required fields are missing. Use `defineEmailAdapter` from
	 * `@senly/email` for a custom provider.
	 *
	 * | Adapter | Import |
	 * |---|---|
	 * | `resendAdapter` | `@senly/email/resend-adapter` |
	 * | `inboundAdapter` | `@senly/email/inbound-adapter` |
	 * | `postMarkAdapter` | `@senly/email/postmark-adapter` |
	 * | `sendGridAdapter` | `@senly/email/sendgrid-adapter` |
	 * | `awsSesAdapter` | `@senly/email/aws-ses-adapter` |
	 * | `mailerSendAdapter` | `@senly/email/mailersend-adapter` |
	 * | `nodeMailerAdapter` | `@senly/email/nodemailer-adapter` |
	 *
	 * @example Resend
	 * ```ts
	 * import { resendAdapter } from "@senly/email/resend-adapter";
	 *
	 * email: resendAdapter({
	 *   apiKey: process.env.RESEND_API_KEY,
	 *   from: "Acme <billing@acme.com>",
	 *   brand: {
	 *     name: "Acme Inc",
	 *     logoUrl: "https://acme.com/logo.png",
	 *     supportEmail: "support@acme.com",
	 *   },
	 * })
	 * ```
	 *
	 * @see https://senly.app/docs/email/adapters
	 */
	email?: EmailAdapter;

	/**
	 * Object storage for FILE_DOWNLOADS benefits, backed by your own bucket. Senly
	 * stores only the object key and serves bytes through short-lived signed URLs.
	 * When absent, the file-download endpoints fail loud rather than silently succeed.
	 */
	storage?: StorageAdapter | undefined;

	/**
	 * Telemetry configuration
	 */
	telemetry?:
		| {
				/**
				 * Enable telemetry collection
				 *
				 * @default false
				 */
				enabled?: boolean;
				/**
				 * Enable debug mode
				 *
				 * @default false
				 */
				debug?: boolean;
		  }
		| undefined;

	/**
	 * Tax recording configuration.
	 */
	tax?:
		| {
				/**
				 * VAT recognition basis, per the merchant's KRA registration.
				 * - `"cash"`: VAT is recognized at payment and split into VAT_PAYABLE
				 *   by the capture posting.
				 * - `"accrual"`: VAT arises at invoice finalization. Not implemented, so
				 *   init rejects it rather than silently mis-booking.
				 *
				 * @default "cash"
				 */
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
