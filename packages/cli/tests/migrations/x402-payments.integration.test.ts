import { createHash, randomUUID } from "node:crypto";

import { authorizationMatchKey } from "@senly/provider";
import { evm } from "@senly/provider/evm";
import { buildSchema } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import { removePayer } from "@/core/payments/payer-identifier";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { X402PaymentSave } from "@/core/types/context";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	classifyRefusal,
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { installCatalog } from "../../../senly/tests/support/provider-scope";
import { runPendingSteps } from "../../src/migrations/run-steps";
import { x402Payments } from "../../src/migrations/steps/2026-11-28-04-x402-payments";

const fullSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables,
	plugins: [],
});
const schemaTables = new Set(fullSchema.tables.map((table) => table.name));
const STEPS = [x402Payments] as const;

const NETWORK = "base-sepolia";
const ASSET = "usdc";
const PAYER_CHECKSUMMED = "0x22222222222222222222222222222222222222Ab";
const PAYER = PAYER_CHECKSUMMED.toLowerCase();
const SIGNATURE = `0x${"cd".repeat(65)}`;
const RESOURCE = "https://api.example.com/v1/market-data/quote?symbol=KES";
const LONG_RESOURCE = `https://api.example.com/v1/reports/${"a".repeat(3_100)}`;

const nonceOf = (seed: string) =>
	`0x${createHash("sha256").update(seed).digest("hex")}`;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"x402_payments migration step on %s",
	(engine) => {
		let db: MigratedDatabase;
		let customerId: string;
		let restoreCatalog: () => void;

		beforeAll(async () => {
			restoreCatalog = installCatalog({
				mode: "test",
				providers: {},
				transfers: [evm()],
			});
			db = await startMigratedDatabase(
				engine,
				schemaWithout(["x402_payments"]),
			);
			const plan = await db.plan();
			expect(plan.upToDate).toBe(false);
			await db.apply(plan);
			customerId = randomUUID();
			await db.insert("customers", {
				id: customerId,
				email: `x402-${customerId}@example.com`,
				first_name: "Agent",
			});
		}, 300_000);

		afterAll(async () => {
			restoreCatalog?.();
			await db?.teardown();
		}, 60_000);

		const intentAndAttempt = async (status = "PENDING") => {
			const intentId = randomUUID();
			await db.insert("payment_intents", {
				id: intentId,
				customer_id: customerId,
				amount: 5,
				currency: "USD",
				status: "PROCESSING",
				metadata: JSON.stringify({ kind: "x402" }),
			});
			const attemptId = randomUUID();
			await db.insert("payment_attempts", {
				id: attemptId,
				payment_intent_id: intentId,
				provider: "EVM",
				network: NETWORK,
				account: "0x1111111111111111111111111111111111111111",
				flow: "PAYER_TRANSFER",
				status,
				amount: 5,
				currency: "USD",
				asset_id: ASSET,
				asset_symbol: "USDC",
				asset_decimals: 6,
				asset_unit: "USD",
				asset_amount: "50000",
				asset_offset: "0",
				asset_amount_received: "0",
			});
			return { intentId, attemptId };
		};

		const saveInput = async (
			overrides: Partial<X402PaymentSave> = {},
		): Promise<X402PaymentSave> => {
			const { intentId, attemptId } = await intentAndAttempt();
			return {
				verification: { isValid: true },
				provider: "EVM",
				payment_intent_id: intentId,
				attempt_id: attemptId,
				network: NETWORK,
				asset_id: ASSET,
				payer: PAYER_CHECKSUMMED,
				nonce: nonceOf(randomUUID()),
				resource_url: RESOURCE,
				method: "get",
				payment_identifier: null,
				request_fingerprint: createHash("sha256")
					.update(randomUUID())
					.digest("hex"),
				customer_id: customerId,
				...overrides,
			};
		};

		it("records the step once and plans nothing on a second migrate", async () => {
			const run = () =>
				db.withConnection((query) =>
					runPendingSteps(
						{
							query,
							dialect: db.dialect,
							steps: STEPS,
							schemaTables,
							rerun: "senly migrate",
						},
						"after_diff",
					),
				);
			expect(await run()).toEqual(["2026-11-28-04-x402-payments"]);
			expect((await db.plan()).upToDate).toBe(true);
			expect(await run()).toEqual([]);
		}, 120_000);

		it("refuses a second row with the same (network, asset_id, payer, nonce) and resolves a repeat save to the stored row", async () => {
			const input = await saveInput();
			const saved = await db.internal.saveX402Payment(input);
			expect(saved.kind).toBe("saved");
			expect(saved.payment).toMatchObject({
				status: "VERIFIED",
				send_status: "not_sent",
				payer: PAYER,
				nonce: input.nonce,
				method: "GET",
				resource_url_hash: createHash("sha256").update(RESOURCE).digest("hex"),
			});

			const other = await intentAndAttempt();
			const refusal = await db
				.insert("x402_payments", {
					id: randomUUID(),
					payment_intent_id: other.intentId,
					attempt_id: other.attemptId,
					network: NETWORK,
					asset_id: ASSET,
					payer: PAYER,
					nonce: input.nonce,
					resource_url: `${RESOURCE}&other=1`,
					resource_url_hash: createHash("sha256")
						.update(`${RESOURCE}&other=1`)
						.digest("hex"),
					method: "GET",
					request_fingerprint: "f".repeat(64),
				})
				.then(
					() => null,
					(error) => classifyRefusal(error).kind,
				);
			expect(refusal).toBe("unique");

			const repeat = await db.internal.saveX402Payment({
				...(await saveInput()),
				nonce: input.nonce.toUpperCase().replace("0X", "0x"),
			});
			expect(repeat).toEqual({ kind: "existing", payment: saved.payment });
			expect(
				await db.internal.findX402PaymentByAuthorization({
					network: NETWORK,
					asset_id: ASSET,
					payer: PAYER_CHECKSUMMED,
					nonce: input.nonce,
				}),
			).toEqual(saved.payment);
		}, 120_000);

		it("holds the ref:auth key only for a verified payment and keeps it held when the attempt's keys are released", async () => {
			const unverified = await saveInput();
			await expect(
				db.internal.saveX402Payment({
					...unverified,
					verification: Object.assign(
						{ isValid: true as const },
						{ isValid: false },
					),
				}),
			).rejects.toThrow(/verified/);
			expect(
				await db.internal.listPaymentAttemptMatchKeysForAttempt(
					unverified.attempt_id,
				),
			).toEqual([]);

			const input = await saveInput();
			await db.internal.saveX402Payment(input);
			const key = authorizationMatchKey({
				assetId: ASSET,
				payer: PAYER,
				nonce: input.nonce,
			});
			await db.internal.createPaymentAttemptMatchKey({
				attempt_id: input.attempt_id,
				provider: "EVM",
				network: NETWORK,
				match_key: `amt:other:${randomUUID()}`,
			});
			const releasedAt = new Date("2026-11-28T10:00:00.000Z");
			expect(
				await db.internal.releasePaymentAttemptMatchKeys(input.attempt_id, {
					released_at: releasedAt,
					quarantine_until: releasedAt,
				}),
			).toBe(1);
			expect(
				await db.internal.findHeldPaymentAttemptMatchKey("EVM", NETWORK, key),
			).toMatchObject({ match_key: key, active: true, reserved: true });
		}, 120_000);

		it("answers 409 for the same payment_identifier with another fingerprint on one resource, and returns the stored row for the same fingerprint", async () => {
			const identifier = `pay_${randomUUID()}`;
			const first = await saveInput({ payment_identifier: identifier });
			const saved = await db.internal.saveX402Payment(first);

			await expect(
				db.internal.saveX402Payment(
					await saveInput({ payment_identifier: identifier }),
				),
			).rejects.toMatchObject({
				errorCode: "X402_PAYMENT_IDENTIFIER_REUSE",
				statusCode: 409,
			});

			await expect(
				db.internal.saveX402Payment(
					await saveInput({
						payment_identifier: identifier,
						request_fingerprint: first.request_fingerprint,
					}),
				),
			).resolves.toEqual({ kind: "existing", payment: saved.payment });

			const elsewhere = await db.internal.saveX402Payment(
				await saveInput({
					payment_identifier: identifier,
					resource_url: `${RESOURCE}&page=2`,
				}),
			);
			expect(elsewhere.kind).toBe("saved");
		}, 120_000);

		it("keys a resource URL longer than any index allows by its SHA-256, so URLs that differ past the index limit stay distinct", async () => {
			const identifier = `pay_${randomUUID()}`;
			const first = await db.internal.saveX402Payment(
				await saveInput({
					payment_identifier: identifier,
					resource_url: `${LONG_RESOURCE}1`,
				}),
			);
			const second = await db.internal.saveX402Payment(
				await saveInput({
					payment_identifier: identifier,
					resource_url: `${LONG_RESOURCE}2`,
				}),
			);
			expect(first.kind).toBe("saved");
			expect(second.kind).toBe("saved");
			expect(first.payment.resource_url).toHaveLength(LONG_RESOURCE.length + 1);
			expect(first.payment.resource_url_hash).not.toBe(
				second.payment.resource_url_hash,
			);
		}, 120_000);

		it("moves a row only from a state the event allows, and moves VOIDED to UNDELIVERED on a late settle", async () => {
			const { payment } = await db.internal.saveX402Payment(await saveInput());
			const voided = await db.internal.moveX402Payment(payment.id, {
				type: "VOID",
			});
			expect(voided?.status).toBe("VOIDED");
			expect(
				await db.internal.moveX402Payment(payment.id, { type: "CLAIM" }),
			).toBeNull();
			const late = await db.internal.moveX402Payment(payment.id, {
				type: "SETTLED_UNDELIVERED",
			});
			expect(late?.status).toBe("UNDELIVERED");
			expect(
				await db.internal.moveX402Payment(payment.id, {
					type: "SETTLED_UNDELIVERED",
				}),
			).toBeNull();
		}, 120_000);

		it("replaces the payer on removal and still resolves the known nonce by its stored row", async () => {
			const input = await saveInput();
			const { payment } = await db.internal.saveX402Payment(input);
			await expect(
				removePayer(db.adapter, { attemptIds: [input.attempt_id] }),
			).rejects.toThrow(/instance secret/);
			await removePayer(db.adapter, {
				attemptIds: [input.attempt_id],
				instanceSecret: "migrated-database-instance-secret-0123456789",
			});
			const stored = await db.internal.findX402PaymentById(payment.id);
			expect(stored?.payer).toMatch(/^[0-9a-f]{64}$/);
			const keys = await db.internal.listPaymentAttemptMatchKeysForAttempt(
				input.attempt_id,
			);
			expect(keys.map((key) => key.match_key)).toEqual([
				authorizationMatchKey({
					assetId: ASSET,
					payer: stored?.payer ?? "",
					nonce: input.nonce,
				}),
			]);
			expect(JSON.stringify(keys)).not.toContain(PAYER.slice(2));
			expect(keys[0]).toMatchObject({ active: true, reserved: true });
			expect(
				await db.internal.findX402PaymentByAuthorization({
					network: NETWORK,
					asset_id: ASSET,
					payer: PAYER_CHECKSUMMED,
					nonce: input.nonce,
				}),
			).toEqual(stored);
			await expect(
				db.internal.saveX402Payment({
					...(await saveInput()),
					nonce: input.nonce,
				}),
			).resolves.toMatchObject({
				kind: "existing",
				payment: { id: payment.id },
			});
		}, 120_000);

		it("stores no signature column and no signature value", async () => {
			const columns = await db.query(
				db.dialect === "postgres"
					? "select column_name from information_schema.columns where table_schema = current_schema() and table_name = 'x402_payments'"
					: "select column_name as column_name from information_schema.columns where table_schema = database() and table_name = 'x402_payments'",
			);
			const names = columns.rows.map((row) => String(row.column_name));
			expect(names).toHaveLength(23);
			expect(names.some((name) => name.includes("signature"))).toBe(false);
			const withSignature = {
				...(await saveInput()),
				signature: SIGNATURE,
				payload: { signature: SIGNATURE },
			};
			const { payment } = await db.internal.saveX402Payment(withSignature);
			const rows = await db.query("select * from x402_payments");
			expect(
				rows.rows.some((row) => String(row.id) === payment.id.slice(5)),
			).toBe(true);
			expect(rows.rows.length).toBeGreaterThan(0);
			expect(JSON.stringify(rows.rows)).not.toContain(SIGNATURE.slice(2));
		}, 120_000);
	},
);
