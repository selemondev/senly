import { describe, expect, it } from "bun:test";

import * as z from "zod";

import {
	createSandbox,
	DEFAULT_EVM_USDC_ADDRESS,
	ERC20_TRANSFER_TOPIC,
} from "../src/index";

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

const readJson = async <Schema extends z.ZodType>(
	response: Response,
	schema: Schema,
): Promise<z.output<Schema>> => schema.parse(await response.json());

const postJson = (
	sandbox: ReturnType<typeof createSandbox>,
	path: string,
	body: JsonValue,
) =>
	sandbox.fetch(
		new Request(`http://127.0.0.1:8989${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}),
	);

const getJson = (sandbox: ReturnType<typeof createSandbox>, path: string) =>
	sandbox.fetch(new Request(`http://127.0.0.1:8989${path}`));

describe("EVM stablecoin rail", () => {
	it("records ERC-20 transfers and answers eth_chainId, eth_getLogs, eth_getTransactionReceipt, and eth_call", async () => {
		const sandbox = createSandbox();
		const recipient = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

		const chainIdRes = await postJson(sandbox, "/evm", {
			jsonrpc: "2.0",
			id: 1,
			method: "eth_chainId",
			params: [],
		});
		const chainIdJson = await readJson(
			chainIdRes,
			z.object({ result: z.string() }),
		);
		expect(chainIdJson.result).toBe("0x7a69");

		const transferRes = await postJson(sandbox, "/sandbox/evm/transfer", {
			to: recipient,
			amountBaseUnits: "25000000",
			finalized: false,
		});
		expect(transferRes.status).toBe(200);
		const transfer = await readJson(
			transferRes,
			z.object({
				txHash: z.string(),
				blockNumber: z.number(),
			}),
		);
		expect(transfer.blockNumber).toBe(1);

		const finalizedBefore = await readJson(
			await postJson(sandbox, "/evm", {
				jsonrpc: "2.0",
				id: 2,
				method: "eth_getBlockByNumber",
				params: ["finalized", false],
			}),
			z.object({ result: z.object({ number: z.string() }) }),
		);
		expect(finalizedBefore.result.number).toBe("0x0");

		await postJson(sandbox, "/sandbox/evm/advance-blocks", {
			count: 2,
			finalize: true,
		});

		const logsRes = await postJson(sandbox, "/evm", {
			jsonrpc: "2.0",
			id: 3,
			method: "eth_getLogs",
			params: [
				{
					address: DEFAULT_EVM_USDC_ADDRESS,
					fromBlock: "0x0",
					toBlock: "latest",
					topics: [ERC20_TRANSFER_TOPIC],
				},
			],
		});
		const logsJson = await readJson(
			logsRes,
			z.object({
				result: z.array(
					z.object({
						transactionHash: z.string(),
						data: z.string(),
					}),
				),
			}),
		);
		expect(logsJson.result).toHaveLength(1);
		expect(logsJson.result[0]?.transactionHash).toBe(transfer.txHash);
		expect(BigInt(logsJson.result[0]?.data ?? "0x0")).toBe(25_000_000n);

		const receiptJson = await readJson(
			await postJson(sandbox, "/evm", {
				jsonrpc: "2.0",
				id: 4,
				method: "eth_getTransactionReceipt",
				params: [transfer.txHash],
			}),
			z.object({
				result: z.object({
					status: z.string(),
					logs: z.array(z.unknown()),
				}),
			}),
		);
		expect(receiptJson.result.status).toBe("0x1");
		expect(receiptJson.result.logs).toHaveLength(1);

		const decimalsJson = await readJson(
			await postJson(sandbox, "/evm", {
				jsonrpc: "2.0",
				id: 5,
				method: "eth_call",
				params: [
					{ to: DEFAULT_EVM_USDC_ADDRESS, data: "0x313ce567" },
					"latest",
				],
			}),
			z.object({ result: z.string() }),
		);
		expect(BigInt(decimalsJson.result)).toBe(6n);

		await postJson(sandbox, "/sandbox/reset", {});
		const stateAfterReset = await readJson(
			await getJson(sandbox, "/sandbox/evm/transfers"),
			z.object({
				transfers: z.array(z.unknown()),
				blockNumber: z.number(),
			}),
		);
		expect(stateAfterReset.transfers).toHaveLength(0);
		expect(stateAfterReset.blockNumber).toBe(0);
	});
});

describe("Solana stablecoin rail", () => {
	it("records SPL transfers with attempt reference and serves getSignaturesForAddress + getTransaction", async () => {
		const sandbox = createSandbox();
		const recipient = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
		const reference = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

		const transferRes = await postJson(sandbox, "/sandbox/solana/transfer", {
			to: recipient,
			amountBaseUnits: "15000000",
			reference,
		});
		expect(transferRes.status).toBe(200);
		const transfer = await readJson(
			transferRes,
			z.object({
				signature: z.string(),
				slot: z.number(),
			}),
		);

		const sigsByRef = await readJson(
			await postJson(sandbox, "/solana", {
				jsonrpc: "2.0",
				id: 1,
				method: "getSignaturesForAddress",
				params: [reference],
			}),
			z.object({
				result: z.array(
					z.object({
						signature: z.string(),
						slot: z.number(),
					}),
				),
			}),
		);
		expect(sigsByRef.result).toHaveLength(1);
		expect(sigsByRef.result[0]?.signature).toBe(transfer.signature);

		const txJson = await readJson(
			await postJson(sandbox, "/solana", {
				jsonrpc: "2.0",
				id: 2,
				method: "getTransaction",
				params: [transfer.signature, { encoding: "json" }],
			}),
			z.object({
				result: z.object({
					meta: z.object({
						postTokenBalances: z.array(
							z.object({
								owner: z.string(),
								uiTokenAmount: z.object({ amount: z.string() }),
							}),
						),
					}),
					transaction: z.object({
						message: z.object({
							accountKeys: z.array(z.string()),
						}),
					}),
				}),
			}),
		);
		expect(txJson.result.transaction.message.accountKeys).toContain(reference);
		const recipientBalance = txJson.result.meta.postTokenBalances.find(
			(balance) => balance.owner === recipient,
		);
		expect(recipientBalance?.uiTokenAmount.amount).toBe("15000000");
	});
});

describe("TRON stablecoin rail", () => {
	it("records TRC-20 USDT transfers and serves TronGrid history, block, and tx info endpoints", async () => {
		const sandbox = createSandbox();
		const recipient = "TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE";

		const transferRes = await postJson(sandbox, "/sandbox/tron/transfer", {
			to: recipient,
			amountBaseUnits: "49000000",
		});
		expect(transferRes.status).toBe(200);
		const transfer = await readJson(
			transferRes,
			z.object({
				txId: z.string(),
				blockNumber: z.number(),
			}),
		);

		const historyJson = await readJson(
			await getJson(
				sandbox,
				`/tron/v1/accounts/${recipient}/transactions/trc20?only_to=true`,
			),
			z.object({
				success: z.boolean(),
				data: z.array(
					z.object({
						transaction_id: z.string(),
						value: z.string(),
					}),
				),
			}),
		);
		expect(historyJson.success).toBe(true);
		expect(historyJson.data).toHaveLength(1);
		expect(historyJson.data[0]?.transaction_id).toBe(transfer.txId);
		expect(historyJson.data[0]?.value).toBe("49000000");

		const txInfoJson = await readJson(
			await postJson(sandbox, "/tron/walletsolidity/gettransactioninfobyid", {
				value: transfer.txId,
			}),
			z.object({
				id: z.string(),
				result: z.string(),
				log: z.array(z.unknown()),
			}),
		);
		expect(txInfoJson.id).toBe(transfer.txId);
		expect(txInfoJson.result).toBe("SUCCESS");
		expect(txInfoJson.log).toHaveLength(1);
	});
});
