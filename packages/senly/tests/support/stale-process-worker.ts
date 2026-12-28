import { createInterface } from "node:readline";

import { ApiError } from "@senly/errors";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as z from "zod";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import * as schema from "@/core/generated/drizzle/pg/schema";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { databasePaymentRegistry } from "@/test-support/database-payment-registry";

const modeSchema = z.enum(["live", "test"]);

const commandSchema = z.discriminatedUnion("op", [
	z.object({ op: z.literal("save_attempt"), intentId: z.string() }),
	z.object({
		op: z.literal("save_receipt"),
		intentId: z.string(),
		transactionId: z.string(),
	}),
	z.object({ op: z.literal("update_attempt"), attemptId: z.string() }),
	z.object({
		op: z.literal("claim_receipt"),
		receiptId: z.string(),
		intentId: z.string(),
	}),
	z.object({ op: z.literal("review_receipt"), receiptId: z.string() }),
	z.object({ op: z.literal("mark_checked"), intentId: z.string() }),
	z.object({ op: z.literal("set_pin"), account: z.string() }),
	z.object({ op: z.literal("quit") }),
]);

type WorkerCommand = z.output<typeof commandSchema>;

interface WorkerReply {
	ready?: boolean;
	ok?: boolean;
	id?: string | null;
	errorCode?: string | null;
	statusCode?: number | null;
	message?: string;
}

const connectionString = process.env.SENLY_WORKER_DB_URL;
const mode = modeSchema.parse(process.env.SENLY_WORKER_MODE);
const account = process.env.SENLY_WORKER_ACCOUNT;

if (!connectionString || !account) {
	throw new Error(
		"SENLY_WORKER_DB_URL, SENLY_WORKER_MODE and SENLY_WORKER_ACCOUNT are required.",
	);
}

const pool = new Pool({ connectionString, max: 2 });
const db = drizzle(pool, { schema });
// SAFETY: drizzleAdapter returns a DBAdapter compatible with SenlyOptions.
const adapter = drizzleAdapter(db, {
	provider: "pg",
})({}) as DBAdapter<SenlyOptions>;
const internal = createInternalAdapter(adapter, {
	paymentRegistry: databasePaymentRegistry(),
	runningPaymentMode: () => mode,
	runningNetworkAccount: (provider, network) =>
		provider === "DARAJA" && network === "mpesa" ? account : null,
});

const respond = (payload: WorkerReply) => {
	process.stdout.write(`${JSON.stringify(payload)}\n`);
};

const runCommand = async (cmd: WorkerCommand) => {
	try {
		if (cmd.op === "save_attempt") {
			const created = await internal.createPaymentAttempt({
				payment_intent_id: `pi_${cmd.intentId}`,
				provider: "DARAJA",
				network: "mpesa",
				account,
				flow: "PUSH_PROMPT",
				amount: 150_000,
				currency: "KES",
				asset_id: "KES",
				asset_symbol: "KES",
				asset_decimals: 2,
				asset_unit: "KES",
				asset_amount: 150_000n,
			});
			respond({ ok: true, id: created.id });
			return;
		}
		if (cmd.op === "save_receipt") {
			const created = await internal.createPaymentReceipt({
				currency: "KES",
				provider: "DARAJA",
				provider_transaction_id: cmd.transactionId,
				payment_reference: "INV-9001",
				amount: 150_000,
				provider_transaction_time: "20261122093000",
				occurred_at: 1_795_339_800,
				account: account,
				payer_phone_number: "254708374149",
				payer_is_masked: false,
				payment_intent_id: `pi_${cmd.intentId}`,
				raw: {},
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "150000",
			});
			respond({ ok: true, id: created.id });
			return;
		}
		if (cmd.op === "update_attempt") {
			const updated = await internal.updatePaymentAttemptStatusIfCurrent(
				cmd.attemptId,
				["STARTED"],
				{ status: "PENDING" },
			);
			respond({ ok: true, id: updated?.id ?? null });
			return;
		}
		if (cmd.op === "claim_receipt") {
			const claimed = await internal.claimPaymentReceipt(
				cmd.receiptId,
				`pi_${cmd.intentId}`,
			);
			respond({ ok: true, id: claimed?.id ?? null });
			return;
		}
		if (cmd.op === "review_receipt") {
			const reviewed = await internal.reviewPaymentReceipt(
				cmd.receiptId,
				"manual_check",
			);
			respond({ ok: true, id: reviewed?.id ?? null });
			return;
		}
		if (cmd.op === "mark_checked") {
			await internal.markPaymentIntentsStatusChecked([`pi_${cmd.intentId}`]);
			respond({ ok: true });
			return;
		}
		if (cmd.op === "set_pin") {
			await pool.query(
				`insert into provider_network_accounts (provider, network, account, accepted_by)
				 values ('DARAJA', 'mpesa', $1, 'ops_admin')
				 on conflict (provider, network) do update set account = excluded.account, accepted_by = excluded.accepted_by`,
				[cmd.account],
			);
			respond({ ok: true });
			return;
		}
	} catch (error) {
		if (error instanceof ApiError) {
			respond({
				ok: false,
				errorCode: error.errorCode,
				statusCode: error.statusCode,
				message: error.message,
			});
			return;
		}
		respond({
			ok: false,
			errorCode: null,
			statusCode: null,
			message: error instanceof Error ? error.message : String(error),
		});
	}
};

const lines = createInterface({ input: process.stdin });
respond({ ready: true });

for await (const line of lines) {
	if (!line.trim()) continue;
	const cmd = commandSchema.parse(JSON.parse(line));
	if (cmd.op === "quit") break;
	await runCommand(cmd);
}

await pool.end();
