import { createHash, randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { Currency } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import type { InternalAdapter, X402PaymentSave } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { databasePaymentRegistry } from "@/test-support/database-payment-registry";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";
import {
	ASSET,
	NETWORK,
	PAYER,
	PRICE_BASE_UNITS,
	PROVIDER,
	RECEIVING,
	randomHash,
} from "@/test-support/x402-late-transfer";

type Target = "postgres:16" | "mysql:8.0" | "mysql:8.4" | "mysql:9.7";

const TARGETS: readonly Target[] = [
	"postgres:16",
	"mysql:8.0",
	"mysql:8.4",
	"mysql:9.7",
];

type Backend = { internal: InternalAdapter; teardown: () => Promise<void> };

const setupBackend = async (target: Target): Promise<Backend> => {
	if (target === "postgres:16") {
		const pg = await createTestDatabase();
		return { internal: pg.internalAdapter, teardown: () => pg.teardown() };
	}
	const mysql = await createMySQLHarness(target);
	await mysql.apply(generateSQL({ dialect: "mysql", schema: senlySchema }).sql);
	await mysql.apply(
		generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
	);
	const runtime = await createMySqlRuntime(partialFake<MySqlPool>(mysql.pool), {
		portableSchema: senlySchema,
	});
	// SAFETY: drizzleAdapter returns a DBAdapter<SenlyOptions> for MySQL runtimes.
	const adapter = drizzleAdapter(runtime)(
		partialFake<SenlyOptions>({ version: DEFAULT_VERSION }),
	) as DBAdapter<SenlyOptions>;
	return {
		internal: createInternalAdapter(adapter, {
			paymentRegistry: databasePaymentRegistry(),
			apiVersion: DEFAULT_VERSION,
		}),
		teardown: () => mysql.teardown(),
	};
};

const sha256 = (value: string) =>
	createHash("sha256").update(value, "utf8").digest("hex");

const longUrl = (tail: string) => {
	const base = `https://api.example.com/v1/reports/${randomUUID()}?q=`;
	return `${base}${"a".repeat(8_000 - base.length - 1)}${tail}`;
};

const seedPayment = async (
	internal: InternalAdapter,
	resource_url: string,
	payment_identifier: string,
	request_fingerprint: string,
): Promise<X402PaymentSave> => {
	const customer = await internal.createCustomer({
		email: `x402-long-url-${randomUUID()}@example.com`,
		first_name: "Agent",
	});
	const intent = await internal.createPaymentIntent({
		amount: 5,
		currency: Currency.USD,
		customer_id: customer.id,
		provider: PROVIDER,
	});
	const attempt = await internal.createPaymentAttempt({
		payment_intent_id: intent.id,
		provider: PROVIDER,
		network: NETWORK,
		account: RECEIVING,
		flow: "PAYER_TRANSFER",
		status: "PENDING",
		amount: 5,
		currency: Currency.USD,
		asset_id: ASSET,
		asset_symbol: "USDC",
		asset_decimals: 6,
		asset_unit: Currency.USD,
		asset_amount: PRICE_BASE_UNITS,
	});
	return {
		verification: { isValid: true },
		provider: PROVIDER,
		payment_intent_id: intent.id,
		attempt_id: attempt.id,
		network: NETWORK,
		asset_id: ASSET,
		payer: PAYER,
		nonce: randomHash(),
		resource_url,
		method: "GET",
		payment_identifier,
		request_fingerprint,
		customer_id: customer.id,
	};
};

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"x402 unique keys hold full-length resource URLs (Postgres 16 + MySQL 8.0 / 8.4 / 9.7)",
	() => {
		const backends = new Map<Target, Backend>();

		beforeAll(async () => {
			for (const target of TARGETS) {
				backends.set(target, await setupBackend(target));
			}
		}, 300_000);

		afterAll(async () => {
			await Promise.all(
				TARGETS.map((target) =>
					backends
						.get(target)
						?.teardown()
						.catch(() => {}),
				),
			);
		}, 60_000);

		const backendFor = (target: Target) => {
			const backend = backends.get(target);
			if (!backend) throw new Error(`Missing backend for ${target}`);
			return backend.internal;
		};

		it.each(TARGETS)(
			"%s: stores the full URL and its SHA-256, replays the same request and refuses a different one",
			async (target) => {
				const internal = backendFor(target);
				const url = longUrl("x");
				const identifier = `pid-${randomUUID()}`;
				const first = await internal.saveX402Payment(
					await seedPayment(internal, url, identifier, "f".repeat(64)),
				);
				expect(first.kind).toBe("saved");
				const stored = await internal.findX402PaymentById(first.payment.id);
				expect(stored?.resource_url).toHaveLength(8_000);
				expect(stored?.resource_url).toBe(url);
				expect(stored?.resource_url_hash).toBe(sha256(url));
				expect(stored?.resource_url_hash).toHaveLength(64);

				const replay = await internal.saveX402Payment(
					await seedPayment(internal, url, identifier, "f".repeat(64)),
				);
				expect(replay).toEqual({
					kind: "existing",
					payment: expect.objectContaining({ id: first.payment.id }),
				});

				const reuse = await seedPayment(
					internal,
					url,
					identifier,
					"e".repeat(64),
				);
				const refused = await internal.saveX402Payment(reuse).catch((e) => e);
				expect(refused).toBeInstanceOf(ApiError);
				expect(refused).toMatchObject({
					statusCode: 409,
					errorCode: "X402_PAYMENT_IDENTIFIER_REUSE",
				});
			},
			60_000,
		);

		it.each(TARGETS)(
			"%s: two URLs that differ only in the last character get distinct rows",
			async (target) => {
				const internal = backendFor(target);
				const urlA = longUrl("x");
				const urlB = `${urlA.slice(0, -1)}y`;
				const identifier = `pid-${randomUUID()}`;
				const a = await internal.saveX402Payment(
					await seedPayment(internal, urlA, identifier, "f".repeat(64)),
				);
				const b = await internal.saveX402Payment(
					await seedPayment(internal, urlB, identifier, "f".repeat(64)),
				);
				expect(a.kind).toBe("saved");
				expect(b.kind).toBe("saved");
				expect(b.payment.id).not.toBe(a.payment.id);
				expect(b.payment.resource_url_hash).toBe(sha256(urlB));
				expect(a.payment.resource_url_hash).not.toBe(
					b.payment.resource_url_hash,
				);
			},
			60_000,
		);
	},
);
