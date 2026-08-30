/**
 * Refactor notes:
 * - Removed a dead commented-out rate-limit options block.
 * - Removed the now-unused `RateLimiters` import.
 */

import type { EmailAdapter } from "@senly/email";
import type { LoggerOptions } from "@senly/logger";
import type { ConnectionOptions } from "bullmq";
import type { SenlyAnyPlugin } from "../plugins/types";
import type { ApiVersion } from "../utils/version";
import type { DBAdapterInstance, KyselyDatabaseType } from "./db/adapter";
import type { SenlyQueueOptions } from "./queues.interface";
import type { RedisClient } from "./redis";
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
	 * Trusted headers for callback source IP resolution.
	 * Dev default: `["x-senly-client-ip"]`. Prod default: `[]`.
	 * In production, set the exact header your ingress controls.
	 *
	 * @default ["x-senly-client-ip"] in development, [] in production
	 */
	trustedIpHeaders?: string[] | undefined;

	/**
	 * Trusted browser origins for user-facing HTTP requests.
	 * The app base origin is always trusted automatically when available.
	 */
	trustedOrigins?: string[] | undefined;
	/**
	 * API version pinning.
	 *
	 * @default "2026-08-27"
	 */
	version?: ApiVersion;
	/**
	 * The secret to use for signing webhooks.
	 * By default Senly will look for
	 * the following environment variables:
	 * process.env.SENLY_WEBHOOK_SECRET,
	 * process.env.WEBHOOK_SECRET
	 * If none of these environment variables are set,
	 * Senly will throw an error.
	 * You can generate a strong secret
	 * using the following command:
	 * @example
	 * ```bash
	 * openssl rand -hex 32
	 * ```
	 */
	secret?: string | undefined;

	/**
	 * Preferred runtime logger configuration.
	 *
	 * Use `logger.drain` to send redacted runtime logger records to external
	 * observability systems such as Axiom, Sentry, OTLP, Better Stack, Datadog,
	 * HyperDX, PostHog, file drains, or your own custom drain.
	 *
	 * Use `logger.sampling` to control which records reach the external drain.
	 * Internal safety rules still keep important errors and provider/payment
	 * failures, and the internal devtool stream always receives runtime records.
	 *
	 * This is best-effort observability only. It does not create durable domain
	 * events, audit logs, payment events, provider event records, idempotency
	 * records, ledger records, or webhook delivery records.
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
	 * Explicit BullMQ-compatible Redis connection for background queues.
	 *
	 * The normalized `redis` adapter satisfies rate limiting and coordination,
	 * but BullMQ requires an ioredis-compatible connection. When the `redis`
	 * adapter is the ioredis adapter, its connection is reused automatically.
	 * When it is a REST-only adapter (e.g. Upstash), you must supply this
	 * connection — otherwise startup fails rather than silently connecting
	 * BullMQ to a default localhost instance.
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
	 * Email adapter for transactional delivery.
	 *
	 * Senly uses this to send invoices, receipts, and subscription lifecycle emails.
	 *
	 * Email config now lives inside the provider adapter. Every adapter accepts a
	 * single config object that includes provider credentials plus shared email
	 * metadata such as `from` and `brand`.
	 *
	 * `brand` replaces the previous flat `companyName`, `logoUrl`, and
	 * `supportEmail` fields.
	 *
	 * Provider adapter factories accept runtime config values and fail fast during
	 * construction when required fields are missing.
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
	 * @example Inbound
	 * ```ts
	 * import { inboundAdapter } from "@senly/email/inbound-adapter";
	 *
	 * email: inboundAdapter({
	 *   apiKey: process.env.INBOUND_API_KEY,
	 *   from: "Acme <billing@acme.com>",
	 *   brand: {
	 *     name: "Acme Inc",
	 *     logoUrl: "https://acme.com/logo.png",
	 *     supportEmail: "support@acme.com",
	 *   },
	 * })
	 * ```
	 *
	 * @example Postmark
	 * ```ts
	 * import { postMarkAdapter } from "@senly/email/postmark-adapter";
	 *
	 * email: postMarkAdapter({
	 *   serverToken: process.env.POSTMARK_SERVER_TOKEN,
	 *   from: "Acme <billing@acme.com>",
	 *   brand: {
	 *     name: "Acme Inc",
	 *     logoUrl: "https://acme.com/logo.png",
	 *     supportEmail: "support@acme.com",
	 *   },
	 * })
	 * ```
	 *
	 * @example SendGrid
	 * ```ts
	 * import { sendGridAdapter } from "@senly/email/sendgrid-adapter";
	 *
	 * email: sendGridAdapter({
	 *   apiKey: process.env.SENDGRID_API_KEY,
	 *   from: "Acme <billing@acme.com>",
	 *   brand: {
	 *     name: "Acme Inc",
	 *     logoUrl: "https://acme.com/logo.png",
	 *     supportEmail: "support@acme.com",
	 *   },
	 * })
	 * ```
	 *
	 * @example AWS SES
	 * ```ts
	 * import { awsSesAdapter } from "@senly/email/aws-ses-adapter";
	 *
	 * email: awsSesAdapter({
	 *   region: "us-east-1",
	 *   from: "Acme <billing@acme.com>",
	 *   brand: {
	 *     name: "Acme Inc",
	 *     logoUrl: "https://acme.com/logo.png",
	 *     supportEmail: "support@acme.com",
	 *   },
	 * })
	 * ```
	 *
	 * @example MailerSend
	 * ```ts
	 * import { mailerSendAdapter } from "@senly/email/mailersend-adapter";
	 *
	 * email: mailerSendAdapter({
	 *   apiKey: process.env.MAILERSEND_API_KEY,
	 *   from: "Acme <billing@acme.com>",
	 *   brand: {
	 *     name: "Acme Inc",
	 *     logoUrl: "https://acme.com/logo.png",
	 *     supportEmail: "support@acme.com",
	 *   },
	 * })
	 * ```
	 *
	 * @example Nodemailer SMTP
	 * ```ts
	 * import { nodeMailerAdapter } from "@senly/email/nodemailer-adapter";
	 *
	 * email: nodeMailerAdapter({
	 *   host: "smtp.gmail.com",
	 *   port: 465,
	 *   auth: {
	 *     user: "you@gmail.com",
	 *     pass: "app-password",
	 *   },
	 *   from: "Acme <billing@acme.com>",
	 *   brand: {
	 *     name: "Acme Inc",
	 *     logoUrl: "https://acme.com/logo.png",
	 *     supportEmail: "support@acme.com",
	 *   },
	 * })
	 * ```
	 *
	 * @example Custom adapter
	 * ```ts
	 * import { defineEmailAdapter } from "@senly/email";
	 *
	 * const email = defineEmailAdapter({
	 *   async send(params) {
	 *     const accepted = Array.isArray(params.to) ? params.to : [params.to];
	 *
	 *     // Call your in-house provider or custom email microservice here.
	 *     return {
	 *       id: crypto.randomUUID(),
	 *       provider: "custom",
	 *       accepted,
	 *     };
	 *   },
	 * });
	 *
	 * createSenly({
	 *   email,
	 * });
	 * ```
	 *
	 * @see https://senly.app/docs/email/adapters
	 */
	email?: EmailAdapter;

	/**
	 * Object storage adapter for FILE_DOWNLOADS benefits.
	 *
	 * Senly never hosts benefit files itself: inject a StorageAdapter backed by
	 * your own bucket (S3, Cloudflare R2, MinIO, Backblaze) and Senly stores only
	 * the object key + metadata, serving bytes to entitled customers through a
	 * short-lived signed URL. When absent, the file-download endpoints fail loud
	 * (secure-by-default): a merchant who never configured storage cannot upload
	 * or issue download URLs, rather than silently succeeding.
	 *
	 * @see ./storage.ts (StorageAdapter), core/storage/s3-storage-adapter.ts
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
				 * - `"cash"` (default): VAT is recognized at payment and split into
				 *   VAT_PAYABLE by the capture posting (merchant-ledger.md §3a).
				 * - `"accrual"`: VAT arises at invoice finalization. This requires the
				 *   finalization (Option B) model, which is not implemented — init
				 *   rejects it rather than silently mis-booking.
				 *
				 * @default "cash"
				 */
				vatBasis?: "cash" | "accrual";
		  }
		| undefined;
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
