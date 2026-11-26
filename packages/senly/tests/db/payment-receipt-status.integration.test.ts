import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PaymentReceiptInsert } from "@/core/types/context";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const UNVERIFIED = { verification: { reason: "pull", confirmations: [] } };

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"payment receipt statuses on %s",
	(engine) => {
		let db: MigratedDatabase;
		let sequence = 0;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const createIntent = async () => {
			const customerId = uuidv7();
			const intentId = uuidv7();
			await db.insert("customers", {
				id: customerId,
				first_name: "Amina",
				email: `${customerId}@example.com`,
			});
			await db.insert("payment_intents", {
				currency: "KES",
				id: intentId,
				customer_id: customerId,
				amount: 150_000,
				phone_number: "254708374149",
				payment_provider: "DARAJA",
			});
			return `pi_${intentId}`;
		};

		const receiptInput = (
			fields: Partial<PaymentReceiptInsert> = {},
		): PaymentReceiptInsert => {
			sequence += 1;
			return {
				currency: "KES",
				provider: "DARAJA",
				provider_transaction_id: `SKL${engine.replace(/\W/g, "")}${sequence}`,
				payment_reference: "INV-2041",
				amount: 150_000,
				provider_transaction_time: "20261122093000",
				provider_recorded_at: 1_795_339_800,
				receiver_account_id: "600123",
				payer_phone_number: "254708374149",
				payer_is_masked: false,
				raw_payload: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "150000",
				...fields,
			};
		};

		const transitionsOf = async (id: string) => {
			const { rows } = await db.query(
				engine === "postgres:16"
					? "select status_changes::text as changes from payment_receipts where id = $1"
					: "select cast(status_changes as char) as changes from payment_receipts where id = ?",
				[id],
			);
			// SAFETY: payment_receipts.status_changes is the JSON array of moves the adapter writes.
			const changes = JSON.parse(String(rows[0]?.changes)) as {
				from: string;
				to: string;
			}[];
			return changes.map(({ from, to }) => `${from}->${to}`);
		};

		it("settles a detected receipt once and appends one status change", async () => {
			const receipt = await db.internal.createPaymentReceipt(
				receiptInput({ raw_payload: UNVERIFIED }),
			);
			expect(receipt.status).toBe("DETECTED");
			const intentId = await createIntent();

			const claimed = await db.internal.claimPaymentReceipt(
				receipt.id,
				intentId,
			);
			expect([claimed?.status, claimed?.settled_at === null]).toEqual([
				"SETTLED",
				false,
			]);
			expect(await transitionsOf(receipt.id)).toEqual(["DETECTED->SETTLED"]);

			expect(
				await db.internal.claimPaymentReceipt(receipt.id, intentId),
			).toBeNull();
			const updated = await db.internal.updatePaymentReceipt(receipt.id, {
				payment_intent_id: intentId,
				raw_payload: {},
			});
			expect(updated.status).toBe("SETTLED");
			expect(await transitionsOf(receipt.id)).toEqual(["DETECTED->SETTLED"]);
		});

		it("creates an unlinked verified receipt UNMATCHED and settles it when an intent claims it", async () => {
			const receipt = await db.internal.createPaymentReceipt(receiptInput());
			expect([receipt.status, receipt.settled_at]).toEqual(["UNMATCHED", null]);

			const claimed = await db.internal.claimPaymentReceipt(
				receipt.id,
				await createIntent(),
			);
			expect(claimed?.status).toBe("SETTLED");
			expect(await transitionsOf(receipt.id)).toEqual(["UNMATCHED->SETTLED"]);
		});

		it("moves a detected receipt to UNMATCHED once its check passes with no link", async () => {
			const receipt = await db.internal.createPaymentReceipt(
				receiptInput({ raw_payload: UNVERIFIED }),
			);
			const confirmed = await db.internal.updatePaymentReceiptUnderLock(
				receipt.id,
				() => ({
					amount: 120_000,
					normalized_payer_phone_number: "254711000111",
					raw_payload: {},
				}),
			);
			expect({
				status: confirmed?.status,
				asset_amount: confirmed?.asset_amount,
				payer_type: confirmed?.payer_type,
				payer_identifier: confirmed?.payer_identifier,
			}).toEqual({
				status: "UNMATCHED",
				asset_amount: "120000",
				payer_type: "phone",
				payer_identifier: "254711000111",
			});
			expect(await transitionsOf(receipt.id)).toEqual(["DETECTED->UNMATCHED"]);
		});

		it("writes one settled receipt for a push-prompt payment however often it is recorded", async () => {
			const intentId = await createIntent();
			const input = { ...receiptInput(), payment_intent_id: intentId };
			const first = await db.internal.recordPushPromptReceipt(input);
			const again = await db.internal.recordPushPromptReceipt(input);
			expect([first.status, again.id]).toEqual(["SETTLED", first.id]);
			expect(
				await db.select("payment_receipts", {
					provider_transaction_id: input.provider_transaction_id,
				}),
			).toHaveLength(1);
		});

		it("settles an unverified confirmation that already holds the push-prompt receipt number", async () => {
			const held = await db.internal.createPaymentReceipt(
				receiptInput({ raw_payload: UNVERIFIED }),
			);
			const intentId = await createIntent();
			const recorded = await db.internal.recordPushPromptReceipt({
				...receiptInput({
					provider_transaction_id: held.provider_transaction_id,
				}),
				payment_intent_id: intentId,
			});
			expect([
				recorded.id,
				recorded.status,
				recorded.payment_intent_id,
			]).toEqual([held.id, "SETTLED", intentId.slice("pi_".length)]);
			expect(await transitionsOf(held.id)).toEqual(["DETECTED->SETTLED"]);
		});
	},
);
