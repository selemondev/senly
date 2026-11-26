import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { uuidv7 } from "uuidv7";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "vitest";
import * as z from "zod";

import { loadProviders, readStoredPins } from "@/core/providers/load";
import type { Catalog, EnvSnapshot } from "@/core/providers/types";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const here = dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = join(here, "../support/stale-process-worker.ts");

const workerReplySchema = z.object({
	ready: z.boolean().optional(),
	ok: z.boolean().optional(),
	id: z.string().nullable().optional(),
	errorCode: z.string().nullable().optional(),
	statusCode: z.number().nullable().optional(),
	message: z.string().optional(),
});

type WorkerReply = z.output<typeof workerReplySchema>;

type WorkerCommand =
	| { op: "save_attempt"; intentId: string }
	| { op: "save_receipt"; intentId: string; transactionId: string }
	| { op: "update_attempt"; attemptId: string }
	| { op: "claim_receipt"; receiptId: string; intentId: string }
	| { op: "review_receipt"; receiptId: string }
	| { op: "mark_checked"; intentId: string }
	| { op: "set_pin"; account: string }
	| { op: "quit" };

class StaleGuardWorker {
	private readonly proc: ChildProcessWithoutNullStreams;
	private readonly iterator: AsyncIterator<string>;
	private stderr = "";

	constructor(
		connectionString: string,
		mode: "live" | "test",
		account: string,
	) {
		this.proc = spawn(process.execPath, [WORKER_SCRIPT], {
			env: {
				...process.env,
				SENLY_WORKER_DB_URL: connectionString,
				SENLY_WORKER_MODE: mode,
				SENLY_WORKER_ACCOUNT: account,
			},
			stdio: ["pipe", "pipe", "pipe"],
		});
		this.proc.stderr.on("data", (chunk) => {
			this.stderr += String(chunk);
		});
		this.iterator = createInterface({ input: this.proc.stdout })[
			Symbol.asyncIterator
		]();
	}

	async nextLine(): Promise<WorkerReply> {
		const next = await this.iterator.next();
		if (next.done) {
			throw new Error(`Worker exited early. stderr:\n${this.stderr}`);
		}
		return workerReplySchema.parse(JSON.parse(next.value));
	}

	async waitReady(): Promise<void> {
		const line = await this.nextLine();
		expect(line).toEqual({ ready: true });
	}

	async send(command: WorkerCommand): Promise<WorkerReply> {
		this.proc.stdin.write(`${JSON.stringify(command)}\n`);
		return this.nextLine();
	}

	async close(): Promise<void> {
		if (this.proc.exitCode === null) {
			this.proc.stdin.write(`${JSON.stringify({ op: "quit" })}\n`);
			this.proc.stdin.end();
			await new Promise<void>((resolve) => {
				this.proc.once("exit", () => resolve());
			});
		}
	}
}

describe.skipIf(skip !== null)(
	"two-process mode and pinned-address guards on PostgreSQL",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
		});

		const createIntent = async () => {
			const customerId = uuidv7();
			const intentId = uuidv7();
			await kit.pool.query(
				`insert into customers (id, first_name, email) values ($1, $2, $3)`,
				[customerId, "Amina", `${customerId}@example.com`],
			);
			await kit.pool.query(
				`insert into payment_intents (id, customer_id, amount, currency, phone_number, payment_provider) values ($1, $2, $3, $4, $5, $6)`,
				[intentId, customerId, 150_000, "KES", "254708374149", "DARAJA"],
			);
			return intentId;
		};

		const countsForIntent = async (intentId: string) => ({
			attempts:
				(
					await kit.pool.query<{ n: number }>(
						`select count(*)::int as n from payment_attempts where payment_intent_id = $1`,
						[intentId],
					)
				).rows[0]?.n ?? 0,
			receipts:
				(
					await kit.pool.query<{ n: number }>(
						`select count(*)::int as n from payment_receipts where payment_intent_id = $1`,
						[intentId],
					)
				).rows[0]?.n ?? 0,
		});

		it("refuses stale process A's attempt and receipt saves when process B stamps the other payment mode", async () => {
			const procA = new StaleGuardWorker(
				kit.connectionString,
				"live",
				"600123",
			);
			const procB = new StaleGuardWorker(
				kit.connectionString,
				"test",
				"600123",
			);
			try {
				await Promise.all([procA.waitReady(), procB.waitReady()]);

				const intentB = await createIntent();
				expect(
					await procB.send({ op: "save_attempt", intentId: intentB }),
				).toMatchObject({ ok: true });

				const intentA = await createIntent();
				const attemptRefusal = await procA.send({
					op: "save_attempt",
					intentId: intentA,
				});
				const receiptRefusal = await procA.send({
					op: "save_receipt",
					intentId: intentA,
					transactionId: "STALE_MODE_TX_1",
				});

				expect(attemptRefusal).toMatchObject({
					ok: false,
					errorCode: "INSTANCE_MODE_CHANGED",
					statusCode: 503,
				});
				expect(receiptRefusal).toMatchObject({
					ok: false,
					errorCode: "INSTANCE_MODE_CHANGED",
					statusCode: 503,
				});
				expect(await countsForIntent(intentA)).toEqual({
					attempts: 0,
					receipts: 0,
				});
			} finally {
				await Promise.all([procA.close(), procB.close()]);
			}
		});

		it("refuses stale process A's attempt and receipt transactions when process B changes the pinned receiving address", async () => {
			const procA = new StaleGuardWorker(
				kit.connectionString,
				"test",
				"600123",
			);
			const procB = new StaleGuardWorker(
				kit.connectionString,
				"test",
				"600999",
			);
			try {
				await Promise.all([procA.waitReady(), procB.waitReady()]);

				const initialIntent = await createIntent();
				const initialAttempt = await procA.send({
					op: "save_attempt",
					intentId: initialIntent,
				});
				expect(initialAttempt).toMatchObject({ ok: true });
				if (!initialAttempt.id) {
					throw new Error("Expected initial attempt id");
				}

				const unclaimedReceipt = await kit.internalAdapter.createPaymentReceipt(
					{
						currency: "KES",
						provider: "DARAJA",
						provider_transaction_id: "PIN_CHANGE_UNCLAIMED_1",
						payment_reference: "INV-9002",
						amount: 150_000,
						provider_transaction_time: "20261122094500",
						provider_recorded_at: 1_795_340_700,
						receiver_account_id: "600123",
						payer_phone_number: "254708374149",
						payer_is_masked: false,
						raw_payload: {},
						network: "mpesa",
						asset_id: "KES",
						asset_amount: "150000",
					},
				);

				expect(await procB.send({ op: "set_pin", account: "600999" })).toEqual({
					ok: true,
				});

				const staleIntent = await createIntent();
				const attemptRefusal = await procA.send({
					op: "save_attempt",
					intentId: staleIntent,
				});
				const receiptRefusal = await procA.send({
					op: "save_receipt",
					intentId: staleIntent,
					transactionId: "STALE_PIN_TX_1",
				});
				const updateRefusal = await procA.send({
					op: "update_attempt",
					attemptId: initialAttempt.id,
				});
				const claimRefusal = await procA.send({
					op: "claim_receipt",
					receiptId: unclaimedReceipt.id,
					intentId: staleIntent,
				});

				for (const refusal of [
					attemptRefusal,
					receiptRefusal,
					updateRefusal,
					claimRefusal,
				]) {
					expect(refusal).toMatchObject({
						ok: false,
						errorCode: "RECEIVING_ACCOUNT_CHANGED",
						statusCode: 503,
					});
				}
				expect(await countsForIntent(staleIntent)).toEqual({
					attempts: 0,
					receipts: 0,
				});
				const initialStatus = (
					await kit.pool.query<{ status: string }>(
						`select status from payment_attempts where payment_intent_id = $1`,
						[initialIntent],
					)
				).rows.map((row) => row.status);
				expect(initialStatus).toEqual(["STARTED"]);
				const claimedIntent = (
					await kit.pool.query<{ payment_intent_id: string | null }>(
						`select payment_intent_id from payment_receipts where provider_transaction_id = 'PIN_CHANGE_UNCLAIMED_1'`,
					)
				).rows.map((row) => row.payment_intent_id);
				expect(claimedIntent).toEqual([null]);
			} finally {
				await Promise.all([procA.close(), procB.close()]);
			}
		});

		it("reads stored pins from provider_network_accounts, matches EIP-55 hex case-insensitively, and marks a changed receiving account inactive", async () => {
			await kit.internalAdapter.pinProviderNetworkAccount({
				provider: "EVM",
				network: "base",
				account: "0x111111111111111111111111111111111111AbCd",
			});

			const pins = await readStoredPins(kit.internalAdapter);
			expect(pins).toEqual({
				"EVM:base": "0x111111111111111111111111111111111111AbCd",
			});

			const catalog: Catalog = [
				{
					key: "evm",
					name: "EVM",
					adapterId: "EVM",
					browserTransports: [],
					variables: [{ name: "SENLY_BASE_ADDRESS", secret: false }],
					peers: [],
					networks: [
						{
							id: "base",
							slug: "base",
							name: "Base",
							assets: [{ symbol: "USDC", unit: "USD" }],
							assetSelection: false,
							receivingAccountVariable: "SENLY_BASE_ADDRESS",
							mode: () => "test",
							required: {
								name: "collect",
								port: "collect",
								warnWhenUnset: false,
								requirements: [
									{ kind: "all", variables: ["SENLY_BASE_ADDRESS"] },
								],
							},
							optional: [],
							validate: () => [],
						},
					],
				},
			];
			const sameCaseInsensitive: EnvSnapshot = Object.freeze({
				NODE_ENV: "test",
				SENLY_BASE_ADDRESS: "0x111111111111111111111111111111111111abcd",
			});
			const matchedReport = await loadProviders({
				catalog,
				env: sameCaseInsensitive,
				baseURL: null,
				storedMode: null,
				pins,
			});
			expect(matchedReport.providers[0]?.status).toBe("active");

			const env: EnvSnapshot = Object.freeze({
				NODE_ENV: "test",
				SENLY_BASE_ADDRESS: "0x2222222222222222222222222222222222222222",
			});

			const report = await loadProviders({
				catalog,
				env,
				baseURL: null,
				storedMode: null,
				pins,
			});

			expect(report.providers[0]?.status).toBe("inactive");
			expect(report.providers[0]?.networks[0]).toMatchObject({
				id: "base",
				state: "account_pending",
				reasons: [{ kind: "receiving_account_changed" }],
			});
		});

		it("pins on first unsolicited receipt and guards reviewPaymentReceipt and markPaymentIntentsStatusChecked", async () => {
			const procA = new StaleGuardWorker(
				kit.connectionString,
				"test",
				"600123",
			);
			const procB = new StaleGuardWorker(
				kit.connectionString,
				"test",
				"600999",
			);
			try {
				await Promise.all([procA.waitReady(), procB.waitReady()]);

				const intentId = await createIntent();
				expect(
					await procA.send({
						op: "save_receipt",
						intentId,
						transactionId: "FIRST_RECEIPT_PIN_1",
					}),
				).toMatchObject({ ok: true });
				expect(
					await kit.internalAdapter.findProviderNetworkAccount(
						"DARAJA",
						"mpesa",
					),
				).toMatchObject({ account: "600123" });

				const attempt = await procA.send({ op: "save_attempt", intentId });
				expect(attempt).toMatchObject({ ok: true });

				const reviewTarget = await kit.internalAdapter.createPaymentReceipt({
					currency: "KES",
					provider: "DARAJA",
					provider_transaction_id: "REVIEW_GUARD_1",
					payment_reference: "INV-9003",
					amount: 150_000,
					provider_transaction_time: "20261122095000",
					provider_recorded_at: 1_795_341_000,
					receiver_account_id: "600123",
					payer_phone_number: "254708374149",
					payer_is_masked: false,
					raw_payload: {},
					network: "mpesa",
					asset_id: "KES",
					asset_amount: "150000",
				});

				expect(await procB.send({ op: "set_pin", account: "600999" })).toEqual({
					ok: true,
				});

				expect(
					await procA.send({
						op: "review_receipt",
						receiptId: reviewTarget.id,
					}),
				).toMatchObject({
					ok: false,
					errorCode: "RECEIVING_ACCOUNT_CHANGED",
					statusCode: 503,
				});
				expect(
					await procA.send({
						op: "mark_checked",
						intentId,
					}),
				).toMatchObject({
					ok: false,
					errorCode: "RECEIVING_ACCOUNT_CHANGED",
					statusCode: 503,
				});
			} finally {
				await Promise.all([procA.close(), procB.close()]);
			}
		});
	},
);
