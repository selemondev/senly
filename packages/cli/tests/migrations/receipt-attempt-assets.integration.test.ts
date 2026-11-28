import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { findEvmNetworkById } from "@/core/providers/stablecoins";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { pendingSteps, runPendingSteps } from "../../src/migrations/run-steps";
import { receiptAttemptAssets } from "../../src/migrations/steps/2026-11-28-01-receipt-attempt-assets";

const usdc = findEvmNetworkById("base")?.assets[0];

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"2026-11-28-01-receipt-attempt-assets after_diff step on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("moves attempts created from a chain receipt onto the receipt's asset with registry or sibling symbol and decimals, logs assets neither knows, leaves M-Pesa alone, and plans nothing on a second migrate", async () => {
			if (usdc === undefined) throw new Error("the registry has no Base USDC");
			const at = new Date("2026-11-27T09:00:00.000Z");
			const customerId = randomUUID();
			await db.insert("customers", {
				id: customerId,
				email: `assets-${customerId}@example.com`,
				first_name: "Assets",
				balance: 0,
				created_at: at,
				updated_at: at,
			});

			const intent = async (amount: number, currency: string) => {
				const id = randomUUID();
				await db.insert("payment_intents", {
					id,
					customer_id: customerId,
					amount,
					currency,
					status: "SUCCEEDED",
					completed_at: at,
					created_at: at,
					updated_at: at,
				});
				return id;
			};

			const receipt = async (fields: {
				provider: string;
				network: string;
				assetId: string;
				amount: number;
				assetAmount: string;
				currency: string;
			}) => {
				const id = randomUUID();
				await db.insert("payment_receipts", {
					id,
					provider: fields.provider,
					provider_transaction_id: `tx-${id}`,
					payment_reference: `tx-${id}`,
					amount: fields.amount,
					currency: fields.currency,
					provider_transaction_time: "20261127090000",
					provider_recorded_at: at,
					receiver_account_id: "treasury",
					payer_phone_number: "",
					payer_is_masked: false,
					raw_payload: JSON.stringify({}),
					simulated: false,
					status: "SETTLED",
					status_changes: JSON.stringify([]),
					network: fields.network,
					asset_id: fields.assetId,
					asset_amount: fields.assetAmount,
					account: "treasury",
					occurred_at: at,
					created_at: at,
					updated_at: at,
				});
				return id;
			};

			const attempt = async (fields: {
				intentId: string;
				receiptId: string | null;
				provider: string;
				network: string;
				flow: string;
				amount: number;
				currency: string;
				assetId: string;
				assetSymbol: string;
				assetDecimals: number;
				assetUnit: string;
				assetAmount: string;
			}) => {
				const id = randomUUID();
				await db.insert("payment_attempts", {
					id,
					payment_intent_id: fields.intentId,
					receipt_id: fields.receiptId,
					provider: fields.provider,
					network: fields.network,
					account: "treasury",
					flow: fields.flow,
					status: "SUCCEEDED",
					amount: fields.amount,
					currency: fields.currency,
					asset_id: fields.assetId,
					asset_symbol: fields.assetSymbol,
					asset_decimals: fields.assetDecimals,
					asset_unit: fields.assetUnit,
					asset_amount: fields.assetAmount,
					asset_offset: "0",
					asset_amount_received: "0",
					created_at: at,
					updated_at: at,
				});
				return id;
			};

			const currencyAsset = (amount: number) => ({
				provider: "EVM",
				network: "base",
				flow: "UNSOLICITED",
				amount,
				currency: "USD",
				assetId: "USD",
				assetSymbol: "USD",
				assetDecimals: 2,
				assetUnit: "USD",
				assetAmount: String(amount),
			});
			const fromReceipt = async (
				amount: number,
				receiptFields: { assetId: string; amount: number; assetAmount: string },
			) =>
				attempt({
					intentId: await intent(amount, "USD"),
					receiptId: await receipt({
						provider: "EVM",
						network: "base",
						currency: "USD",
						...receiptFields,
					}),
					...currencyAsset(amount),
				});
			const siblingAsset =
				"eip155:8453/erc20:0x00000000000000000000000000000000000000aa";
			const unknownAsset =
				"eip155:8453/erc20:0x00000000000000000000000000000000000000bb";

			await attempt({
				intentId: await intent(775, "USD"),
				receiptId: null,
				provider: "EVM",
				network: "base",
				flow: "PAYER_TRANSFER",
				amount: 775,
				currency: "USD",
				assetId: siblingAsset,
				assetSymbol: "PUSD",
				assetDecimals: 18,
				assetUnit: "USD",
				assetAmount: "7750000000000000000",
			});
			const resolved = await fromReceipt(100_225, {
				assetId: usdc.id,
				amount: 100_225,
				assetAmount: "1002250000",
			});
			const reassigned = await fromReceipt(40_000, {
				assetId: usdc.id,
				amount: 100_225,
				assetAmount: "1002250002",
			});
			const fromSibling = await fromReceipt(500, {
				assetId: siblingAsset,
				amount: 500,
				assetAmount: "5000000000000000000",
			});
			const unknown = await fromReceipt(300, {
				assetId: unknownAsset,
				amount: 300,
				assetAmount: "3000000",
			});
			const mpesa = await attempt({
				intentId: await intent(4_200, "KES"),
				receiptId: await receipt({
					provider: "DARAJA",
					network: "mpesa",
					assetId: "KES",
					amount: 4_200,
					assetAmount: "4200",
					currency: "KES",
				}),
				provider: "DARAJA",
				network: "mpesa",
				flow: "UNSOLICITED",
				amount: 4_200,
				currency: "KES",
				assetId: "KES",
				assetSymbol: "KES",
				assetDecimals: 2,
				assetUnit: "KES",
				assetAmount: "4200",
			});

			expect(await receiptAttemptAssets.isApplied(db.query, db.dialect)).toBe(
				false,
			);
			const runContext = {
				query: db.query,
				dialect: db.dialect,
				steps: [receiptAttemptAssets],
				schemaTables: new Set(receiptAttemptAssets.tables),
				rerun: "npx @senly/cli migrate",
			};
			const stderr = vi
				.spyOn(process.stderr, "write")
				.mockImplementation(() => true);
			try {
				expect(await runPendingSteps(runContext, "after_diff")).toEqual([
					receiptAttemptAssets.id,
				]);
				expect(stderr.mock.calls.map(([line]) => String(line))).toEqual([
					expect.stringContaining(
						`payment attempt ${unknown} moves to asset ${unknownAsset} on base but keeps symbol USD and 2 decimals`,
					),
				]);
			} finally {
				stderr.mockRestore();
			}
			expect(await receiptAttemptAssets.isApplied(db.query, db.dialect)).toBe(
				true,
			);

			const assetOf = async (id: string) => {
				const [row] = await db.select("payment_attempts", { id });
				return {
					asset_id: row?.asset_id,
					asset_symbol: row?.asset_symbol,
					asset_decimals: Number(row?.asset_decimals),
					asset_unit: row?.asset_unit,
					asset_amount: String(row?.asset_amount),
				};
			};
			const paid = {
				asset_id: usdc.id,
				asset_symbol: usdc.symbol,
				asset_decimals: usdc.decimals,
				asset_unit: usdc.unit,
			};
			expect(await assetOf(resolved)).toEqual({
				...paid,
				asset_amount: "1002250000",
			});
			expect(await assetOf(reassigned)).toEqual({
				...paid,
				asset_amount: "400000000",
			});
			expect(await assetOf(fromSibling)).toEqual({
				asset_id: siblingAsset,
				asset_symbol: "PUSD",
				asset_decimals: 18,
				asset_unit: "USD",
				asset_amount: "5000000000000000000",
			});
			expect(await assetOf(unknown)).toEqual({
				asset_id: unknownAsset,
				asset_symbol: "USD",
				asset_decimals: 2,
				asset_unit: "USD",
				asset_amount: "3000000",
			});
			expect(await assetOf(mpesa)).toEqual({
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: "4200",
			});
			expect(await pendingSteps(runContext)).toEqual([]);
		});
	},
);
