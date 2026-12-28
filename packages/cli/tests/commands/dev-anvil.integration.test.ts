import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import {
	createEvmAdapter,
	createEvmFamily,
	findEvmNetworkById,
	type ViemModule,
	foldSourceChecks,
} from "@senly/provider/stablecoins";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadCatalogPeer } from "../../../senly/src/providers/catalog";
import {
	anvilUnavailableReason,
	createAnvilHarness,
	type AnvilHarness,
} from "../../../senly/tests/support/evm/anvil-harness";
import { runDevFund } from "../../src/commands/dev/fund";
import { runDevPay } from "../../src/commands/dev/pay";
import {
	bootstrapLocalChain,
	readTokenBalance,
	sendTestUsdcTransfer,
} from "../../src/commands/dev/rpc";
import {
	ANVIL_BUYER_ACCOUNTS,
	ANVIL_MERCHANT_ADDRESS,
	DEFAULT_FUND_USDC_BASE_UNITS,
	EVM_LOCAL_CHAIN_ID,
	EVM_LOCAL_NETWORK_ID,
	EVM_LOCAL_USDC_ADDRESS,
} from "../../src/commands/dev/test-usdc";

const unavailable = anvilUnavailableReason();

describe.skipIf(unavailable !== null)(
	"senly dev end-to-end on real Anvil",
	() => {
		let anvil: AnvilHarness;
		let viem: ViemModule;
		let dir: string;

		beforeEach(async () => {
			dir = await mkdtemp(join(tmpdir(), "senly-dev-e2e-"));
			anvil = await createAnvilHarness({
				chainId: EVM_LOCAL_CHAIN_ID,
				slotsInAnEpoch: 1,
			});
			// SAFETY: loadCatalogPeer("evm", PROVIDER_CATALOG) returns the installed viem module matching ViemModule.
			viem = (await loadCatalogPeer("evm", PROVIDER_CATALOG)) as ViemModule;
		}, 120_000);

		afterEach(async () => {
			await anvil?.teardown();
			await rm(dir, { recursive: true, force: true });
		}, 30_000);

		it("finalizes the transfer when the first manual block includes it", async () => {
			await bootstrapLocalChain(anvil.rpcUrl);
			await anvil.rpc("evm_setAutomine", [false]);
			const transfer = await sendTestUsdcTransfer(anvil.rpcUrl, {
				tokenAddress: EVM_LOCAL_USDC_ADDRESS,
				from: ANVIL_BUYER_ACCOUNTS[0],
				to: ANVIL_MERCHANT_ADDRESS,
				amountBaseUnits: 7_750_001n,
			});
			expect(await anvil.blockNumber("finalized")).toBeGreaterThanOrEqual(
				transfer.blockNumber,
			);
		}, 120_000);

		it("bootstraps test USDC, funds accounts, settles a seeded USD 7.75 invoice via dev pay, and stays healthy when idle >5 min", async () => {
			const bootstrapped = await bootstrapLocalChain(anvil.rpcUrl);
			expect(bootstrapped.installed).toBe(true);

			for (const buyer of ANVIL_BUYER_ACCOUNTS) {
				const balance = await readTokenBalance(
					anvil.rpcUrl,
					EVM_LOCAL_USDC_ADDRESS,
					buyer,
				);
				expect(balance).toBe(DEFAULT_FUND_USDC_BASE_UNITS);
			}

			const extraBuyer = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
			const funded = await runDevFund({
				cwd: dir,
				address: extraBuyer,
				amount: "50",
				rpcUrl: anvil.rpcUrl,
			});
			expect(funded.balanceBaseUnits).toBe("50000000");

			const localNetwork = findEvmNetworkById(EVM_LOCAL_NETWORK_ID);
			if (!localNetwork) throw new Error("eip155:31337 missing from registry");
			const usdcAsset = localNetwork.assets[0]!;
			const recipient = ANVIL_MERCHANT_ADDRESS.toLowerCase();

			const adapter = createEvmAdapter({
				viem,
				networks: [
					{
						network: localNetwork,
						receivingAccount: recipient,
						rpcUrls: [anvil.rpcUrl],
						assets: localNetwork.assets,
					},
				],
			});

			const signal = new AbortController().signal;
			const headBefore = await adapter.observe!.head(
				EVM_LOCAL_NETWORK_ID,
				new Date(),
				signal,
			);

			interface SeededDemoInvoice {
				id: string;
				amount_due: number;
				currency: string;
				status: "OPEN" | "PAID";
			}
			const invoice: SeededDemoInvoice = {
				id: "in_demo_775",
				amount_due: 775,
				currency: "USD",
				status: "OPEN",
			};
			const attemptId = "pat_01923f3a-7c2e-7000-8000-000000000775";
			const prepared = adapter.collect!.prepare({
				reference: attemptId,
				network: EVM_LOCAL_NETWORK_ID,
				assetId: usdcAsset.id,
				payer: null,
				expectedAmount: 7_750_000n,
				offset: 1n,
				entropy: new Uint8Array(16).fill(1),
			});
			expect(prepared.kind).toBe("prepared");
			if (prepared.kind !== "prepared") throw new Error("expected prepared");
			expect(prepared.amount).toBe(7_750_001n);

			const server: Server = createServer((req, res) => {
				if (req.url?.startsWith("/api/billing/payment_intents")) {
					res.setHeader("content-type", "application/json");
					res.end(
						JSON.stringify({
							object: "list",
							has_more: false,
							data: [
								{
									id: "pi_demo_775",
									invoice_id: invoice.id,
									amount: invoice.amount_due,
									currency: invoice.currency,
									latest_attempt: {
										id: attemptId,
										network: EVM_LOCAL_NETWORK_ID,
										flow: "PAYER_TRANSFER",
										status: "PENDING",
										asset_id: usdcAsset.id,
										asset_symbol: usdcAsset.symbol,
										asset_amount: prepared.amount.toString(),
										next_action: {
											type: "send_transfer",
											network: EVM_LOCAL_NETWORK_ID,
											asset_id: usdcAsset.id,
											recipient: prepared.account,
											amount: prepared.amount.toString(),
										},
									},
								},
							],
						}),
					);
					return;
				}
				res.statusCode = 404;
				res.end();
			});
			await new Promise<void>((resolve) =>
				server.listen(0, "127.0.0.1", resolve),
			);
			// SAFETY: server.listen(0, "127.0.0.1") binds a TCP socket so address() returns AddressInfo.
			const port = (server.address() as AddressInfo).port;

			try {
				const paid = await runDevPay({
					cwd: dir,
					attemptId,
					url: `http://127.0.0.1:${port}`,
					rpcUrl: anvil.rpcUrl,
				});
				expect(paid.amountBaseUnits).toBe("7750001");
				expect(paid.txHash).toMatch(/^0x[0-9a-f]{64}$/);

				const headAfter = await adapter.observe!.head(
					EVM_LOCAL_NETWORK_ID,
					new Date(),
					signal,
				);
				const scanned = await adapter.observe!.scan(
					{
						stream: EVM_LOCAL_NETWORK_ID,
						after: headBefore.position,
						upTo: headAfter.position,
						now: new Date(),
						pending: [],
					},
					signal,
				);
				const matched = scanned.facts.find(
					(fact) =>
						fact.kind === "transfer" &&
						fact.trust === "final" &&
						fact.transaction === paid.txHash &&
						fact.matchKeys.some((key) => prepared.matchKeys.includes(key)),
				);
				expect(matched).toBeDefined();
				if (matched && matched.kind === "transfer") {
					expect(matched.amount).toBe(7_750_001n);
					invoice.status = "PAID";
				}
				expect(invoice.status).toBe("PAID");

				const merchantBalance = await readTokenBalance(
					anvil.rpcUrl,
					EVM_LOCAL_USDC_ADDRESS,
					recipient,
				);
				expect(merchantBalance).toBe(7_750_001n);

				const tenMinutesLater = () => new Date(Date.now() + 600_000);
				const idleLocalFamily = createEvmFamily({
					viem,
					now: tenMinutesLater,
					networks: [
						{
							id: localNetwork.id,
							chainId: localNetwork.chainId,
							rpcUrls: [anvil.rpcUrl],
							receivingAccount: recipient,
							stallAfterSeconds: localNetwork.stall_after_seconds,
							local: true,
							assets: [
								{
									id: usdcAsset.id,
									canonicalAddress: usdcAsset.canonicalAddress,
									symbol: usdcAsset.symbol,
									decimals: usdcAsset.decimals,
								},
							],
						},
					],
				});
				const idleHealth = await idleLocalFamily.check(
					{ network: EVM_LOCAL_NETWORK_ID, source: 0 },
					signal,
				);
				expect(
					idleHealth.find((row) => row.id === "source_0_latest_head"),
				).toMatchObject({
					status: "pass",
					code: null,
				});
				const folded = foldSourceChecks([
					{ source: 0, ok: true, results: idleHealth },
				]);
				expect(folded.outcome).toBe("passed");
				expect(folded.code).toBeNull();
			} finally {
				await new Promise<void>((resolve) => server.close(() => resolve()));
			}
		}, 120_000);
	},
);
