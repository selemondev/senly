import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import * as token from "@solana-program/token";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
	createSolanaAdapter,
	SOLANA_LOCAL_NETWORK_ID,
	SOLANA_NETWORKS,
} from "../../../senly/src/providers/stablecoins";
import { runDevFund } from "../../src/commands/dev/fund";
import { runDev } from "../../src/commands/dev/index";
import { runDevPay } from "../../src/commands/dev/pay";
import {
	findSolanaValidatorBinary,
	readSolanaTokenBalance,
} from "../../src/commands/dev/solana";
import {
	SOLANA_LOCAL_BUYERS,
	SOLANA_LOCAL_MERCHANT_ADDRESS,
} from "../../src/commands/dev/solana-accounts";
import { readSolanaSlot } from "../../src/commands/dev/solana-rpc";
import { DEFAULT_FUND_USDC_BASE_UNITS } from "../../src/commands/dev/test-usdc";
import { detectMode } from "../../src/core/mode";
import { createOutput } from "../../src/core/output";

const AGAVE_BIN = join(
	homedir(),
	".local/share/solana/install/active_release/bin/solana-test-validator",
);
const validator =
	findSolanaValidatorBinary() ?? (existsSync(AGAVE_BIN) ? AGAVE_BIN : null);

describe.skipIf(validator === null)(
	"senly dev end-to-end on real solana-test-validator",
	() => {
		const port = 20_000 + Math.floor(Math.random() * 20_000);
		const rpcUrl = `http://127.0.0.1:${port}`;
		const controller = new AbortController();
		let dir: string;
		let running: ReturnType<typeof runDev>;
		let restoreStderr: () => void;

		beforeAll(async () => {
			dir = await mkdtemp(join(tmpdir(), "senly-dev-solana-e2e-"));
			const { promise: ready, resolve } = Promise.withResolvers<void>();
			const spy = vi
				.spyOn(process.stderr, "write")
				.mockImplementation((chunk) => {
					if (String(chunk).includes("Local Solana chain running")) resolve();
					return true;
				});
			restoreStderr = () => spy.mockRestore();
			running = runDev(
				{
					cwd: dir,
					only: "solana",
					solanaPort: String(port),
					reset: true,
					output: createOutput(
						detectMode({
							json: false,
							nonInteractive: true,
							color: false,
							debug: false,
						}),
					),
					signal: controller.signal,
				},
				{ solana: { findValidator: () => validator } },
			);
			await Promise.race([
				ready,
				running.then(() => {
					throw new Error("senly dev stopped before the chain was ready");
				}),
			]);
		}, 180_000);

		afterAll(async () => {
			controller.abort();
			await running?.catch(() => {});
			restoreStderr?.();
			await rm(dir, { recursive: true, force: true });
		}, 30_000);

		it("funds each buyer with 1,000 test USDC, funds another address, settles a USD 10.35 attempt via dev pay, and passes check while answering", async () => {
			for (const buyer of SOLANA_LOCAL_BUYERS) {
				expect(await readSolanaTokenBalance(rpcUrl, buyer.address)).toBe(
					DEFAULT_FUND_USDC_BASE_UNITS,
				);
			}

			const extra = "Hg3b4mJDukLvhYP67xfmzUHyxgJgn4WKdJdD75TuHXKh";
			const funded = await runDevFund({
				cwd: dir,
				address: extra,
				amount: "50",
				rpcUrl,
			});
			expect(funded.balanceBaseUnits).toBe("50000000");

			const row = SOLANA_NETWORKS.find(
				(network) => network.id === SOLANA_LOCAL_NETWORK_ID,
			);
			if (row === undefined) throw new Error("solana_local missing");
			const asset = row.assets[0]!;
			const adapter = createSolanaAdapter({
				libs: { token },
				networks: [
					{
						network: row,
						receivingAccount: SOLANA_LOCAL_MERCHANT_ADDRESS,
						rpcUrls: [rpcUrl],
						assets: row.assets,
					},
				],
			});
			const signal = new AbortController().signal;

			const health = await adapter.check!({ network: row.id }, signal);
			expect(health.outcome).toBe("passed");

			const attemptId = "pat_01923f3a-7c2e-7000-8000-000000001035";
			const prepared = adapter.collect!.prepare({
				reference: attemptId,
				network: row.id,
				assetId: asset.id,
				payer: null,
				expectedAmount: 10_350_000n,
				offset: 0n,
				entropy: new Uint8Array(16).fill(42),
			});
			if (prepared.kind !== "prepared") throw new Error("expected prepared");
			const action = prepared.nextAction;
			if (action.type !== "send_transfer") throw new Error("expected transfer");

			const server: Server = createServer((req, res) => {
				if (req.url?.startsWith("/api/billing/payment_intents")) {
					res.setHeader("content-type", "application/json");
					res.end(
						JSON.stringify({
							object: "list",
							has_more: false,
							data: [
								{
									id: "pi_pro_plan",
									latest_attempt: {
										id: attemptId,
										network: row.id,
										flow: "PAYER_TRANSFER",
										status: "PENDING",
										asset_id: asset.id,
										asset_symbol: asset.symbol,
										asset_amount: prepared.amount.toString(),
										next_action: {
											type: "send_transfer",
											network: row.id,
											asset_id: asset.id,
											recipient: action.recipient,
											amount: action.amount.toString(),
											reference: action.reference,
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
			const appPort = (server.address() as AddressInfo).port;

			try {
				const after = await readSolanaSlot(rpcUrl);
				const paid = await runDevPay({
					cwd: dir,
					attemptId,
					url: `http://127.0.0.1:${appPort}`,
					rpcUrl,
				});
				expect(paid.amountBaseUnits).toBe("10350000");

				let matched = false;
				for (let attempt = 0; attempt < 120 && !matched; attempt += 1) {
					const head = await adapter.observe!.head(row.id, new Date(), signal);
					const scanned = await adapter.observe!.scan(
						{
							stream: row.id,
							after: { order: after, token: after.toString() },
							upTo: head.position,
							pending: [],
							now: new Date(),
						},
						signal,
					);
					matched = scanned.facts.some(
						(fact) =>
							fact.kind === "transfer" &&
							fact.trust === "final" &&
							fact.transaction === paid.txHash &&
							fact.amount === 10_350_000n &&
							fact.matchKeys.some((key) => prepared.matchKeys.includes(key)),
					);
					if (!matched) await sleep(500);
				}
				expect(matched).toBe(true);
				expect(
					await readSolanaTokenBalance(rpcUrl, SOLANA_LOCAL_MERCHANT_ADDRESS),
				).toBe(10_350_000n);
			} finally {
				await new Promise<void>((resolve) => server.close(() => resolve()));
			}
		}, 180_000);
	},
);
