import * as z from "zod";

import {
	type CallbackEvent,
	type CallbackRequest,
	type TransferFact,
	defineProviderLog,
	type FinalTransfer,
	type ReconciliationPort,
} from "../index";
import type { Connection } from "./account";
import { isAllowedCallbackIp, RECEIPT_NUMBER_PATTERN } from "./api/callbacks";
import {
	buildC2BValidationResponse,
	parseC2BCallbackBody,
	PULL_EMPTY_RESPONSE_CODE,
} from "./api/contracts";
import { CALL_TIMEOUT_MS } from "./api/endpoint";
import type { PullTransactionsResponse } from "./api/messages";
import {
	readDarajaBody,
	validPaybillAmount,
	formatTimestamp,
	formatPullWindowDate,
} from "./api/values";
import { lookup } from "./operations";

function createC2B({
	account,
	sourceIps,
}: {
	account: string;
	sourceIps: readonly string[];
}) {
	function transfer(request: CallbackRequest): TransferFact | null {
		if (!request.sourceIp || !isAllowedCallbackIp(request.sourceIp, sourceIps))
			return null;
		const payment = readDarajaBody(request.body, parseC2BCallbackBody);
		const occurredAt = new Date(payment.transaction_at * 1000);
		if (
			payment.business_short_code !== account ||
			!/^pay\s*bill$/i.test(payment.transaction_type) ||
			!RECEIPT_NUMBER_PATTERN.test(payment.transaction_id) ||
			formatTimestamp(occurredAt.getTime()) !== payment.transaction_time ||
			!payment.bill_ref_number ||
			!payment.msisdn
		)
			return null;
		return {
			type: "transfer",
			trust: "seen",
			transactionId: payment.transaction_id,
			receipt: payment.transaction_id,
			account,
			reference: payment.bill_ref_number,
			occurredAt,
			network: "mpesa",
			asset: "KES",
			value: {
				currency: "KES",
				baseUnits: BigInt(payment.transaction_amount),
				decimals: 2,
			},
		};
	}
	const verify = (request: CallbackRequest) => {
		try {
			return transfer(request) !== null;
		} catch {
			return false;
		}
	};
	const response = () => Response.json(buildC2BValidationResponse());
	return {
		c2bValidation: {
			verify,
			handle(request: CallbackRequest) {
				const fact = transfer(request);
				if (!fact) throw new Error("Invalid paybill validation.");
				return validPaybillAmount(fact.value.baseUnits)
					? response()
					: Response.json(
							buildC2BValidationResponse({ result_code: "C2B00013" }),
						);
			},
		},
		c2bConfirmation: {
			verify,
			handle(request: CallbackRequest): CallbackEvent {
				const fact = transfer(request);
				if (!fact) throw new Error("Invalid paybill confirmation.");
				return { response: response(), eventId: fact.receipt, facts: [fact] };
			},
		},
	};
}

const PULL_WINDOW_MS = 10 * 60_000;
const PULL_HISTORY_MS = 48 * 60 * 60_000;
const schedule = {
	network: "mpesa",
	historyMs: PULL_HISTORY_MS - 60_000,
	windowMs: 6 * 60 * 60_000,
	overlapMs: 15 * 60_000,
	intervalMs: 10 * 60_000,
};
const paybillRow = z.looseObject({ transactionId: z.string().min(1) });
const pullRows = z
	.array(z.union([paybillRow, z.array(paybillRow)]))
	.transform((rows) => rows.flat());
const timestamp = z.iso
	.datetime({ offset: true })
	.regex(/T\d{2}:\d{2}:\d{2}(?:\.0+)?(?:Z|[+-]\d{2}:\d{2})$/);
const shortCodeField = /^(?:business_?)?short_?code$/i;
const statusField = /^(?:transaction_?)?status$/i;
const success = z.string().regex(/^(?:completed|success(?:ful)?)$/i);

function consistentPullFields(
	fields: PullTransactionsResponse | z.output<typeof paybillRow>,
	account: string,
	expectedCode: string,
) {
	for (const [key, value] of Object.entries(fields)) {
		if (
			shortCodeField.test(key) &&
			value !== account &&
			value !== Number(account)
		)
			return false;
		if (/^error_?code$/i.test(key)) return false;
		if (/^currency$/i.test(key) && value !== "KES") return false;
		if (
			/^response_?code$/i.test(key) &&
			value !== expectedCode &&
			value !== Number(expectedCode)
		)
			return false;
		if (/^result_?code$/i.test(key) && value !== 0 && value !== "0")
			return false;
		if (statusField.test(key) && !success.safeParse(value).success)
			return false;
	}
	return true;
}

function createPaybillPull({ account, client, key, mode }: Connection) {
	async function readWindow(
		windowStartMs: number,
		windowEndMs: number,
		signal: AbortSignal,
		expectedTransfer?: {
			transactionId: string;
			reference: string;
			occurredAt: number;
			amount: bigint;
		},
	): Promise<FinalTransfer[] | null> {
		const window = {
			short_code: account,
			start_date: formatPullWindowDate(windowStartMs),
			end_date: formatPullWindowDate(windowEndMs),
		};
		const deadline = AbortSignal.any([
			signal,
			AbortSignal.timeout(CALL_TIMEOUT_MS),
		]);
		const log = defineProviderLog({
			action: expectedTransfer
				? "daraja.paybill.verify"
				: "daraja.paybill.scan",
			provider: { provider: key },
			details: { mode },
		});
		const expires = Date.now() + CALL_TIMEOUT_MS;
		const seenTransactionIds = new Set<string>();
		const verifiedTransfers: FinalTransfer[] = [];
		for (;;) {
			if (Date.now() >= expires)
				throw new Error(
					"Daraja did not finish the Paybill lookup before the deadline.",
				);
			const response = await lookup(log, deadline, () =>
				client.pullTransactions(
					{ ...window, offset: seenTransactionIds.size },
					{ signal: deadline },
				),
			);
			const page = client.parsePullTransactions(response);
			const empty = page.response_code === PULL_EMPTY_RESPONSE_CODE;
			if (!empty && page.response_code !== "1000")
				throw new Error("Daraja could not complete the Paybill verification.");
			if (!consistentPullFields(response, account, page.response_code))
				return null;
			if (
				empty &&
				(response.Response === undefined ||
					response.Response === null ||
					response.Response === "[[]]" ||
					response.Response === "[]")
			)
				break;
			const rows = pullRows.safeParse(response.Response);
			if (
				!rows.success ||
				rows.data.length !== page.total_returned ||
				page.transactions.length !== page.total_returned
			)
				return null;
			if (rows.data.length === 0) break;
			for (const [index, row] of rows.data.entries()) {
				const transaction = page.transactions[index];
				if (
					!transaction?.transaction_id ||
					seenTransactionIds.has(transaction.transaction_id) ||
					!consistentPullFields(row, account, "1000")
				)
					return null;
				seenTransactionIds.add(transaction.transaction_id);
				const transactionId = transaction.transaction_id;
				if (
					expectedTransfer &&
					transactionId !== expectedTransfer.transactionId
				)
					continue;
				if (
					!transaction.transaction_type ||
					row.transactiontype !== transaction.transaction_type
				)
					return null;
				if (
					!expectedTransfer &&
					transaction.transaction_type !== "c2b-pay-bill-debit"
				)
					continue;
				const reference = transaction.bill_ref_number;
				const baseUnits = BigInt(transaction.amount);
				if (
					row.transactionId !== transactionId ||
					!RECEIPT_NUMBER_PATTERN.test(transactionId) ||
					!reference ||
					row.billreference !== reference ||
					transaction.transaction_type !== "c2b-pay-bill-debit" ||
					!timestamp.safeParse(transaction.trx_date).success ||
					transaction.transaction_at === null ||
					transaction.transaction_at < windowStartMs ||
					transaction.transaction_at > windowEndMs ||
					(expectedTransfer &&
						(reference !== expectedTransfer.reference ||
							transaction.transaction_at !== expectedTransfer.occurredAt ||
							baseUnits !== expectedTransfer.amount))
				)
					return null;
				verifiedTransfers.push({
					type: "transfer",
					trust: "final",
					receipt: transactionId,
					transactionId,
					account,
					reference,
					occurredAt: new Date(transaction.transaction_at),
					network: "mpesa",
					asset: "KES",
					value: { currency: "KES", decimals: 2, baseUnits },
				});
			}
		}
		log.info("Daraja returned the complete Paybill window.", {
			outcome: "success",
			details: {
				received: seenTransactionIds.size,
				matched: verifiedTransfers.length,
			},
		});
		return verifiedTransfers;
	}

	async function verifyTransfer(
		input: TransferFact,
		signal: AbortSignal,
	): Promise<FinalTransfer | null> {
		signal.throwIfAborted();
		const { transactionId, reference } = input;
		const occurredAt = input.occurredAt.getTime();
		const amount = input.value.baseUnits;
		const nowMs = Date.now();
		if (
			input.type !== "transfer" ||
			input.trust !== "seen" ||
			input.origin != null ||
			input.account !== account ||
			input.receipt !== transactionId ||
			!RECEIPT_NUMBER_PATTERN.test(transactionId) ||
			!reference?.trim() ||
			input.network !== "mpesa" ||
			input.asset !== "KES" ||
			input.value.currency !== "KES" ||
			input.value.decimals !== 2 ||
			!validPaybillAmount(amount) ||
			!Number.isSafeInteger(occurredAt) ||
			occurredAt % 1000 !== 0 ||
			occurredAt > nowMs ||
			occurredAt < nowMs - PULL_HISTORY_MS
		)
			return null;
		const verifiedTransfers = await readWindow(
			Math.max(nowMs - PULL_HISTORY_MS, occurredAt - PULL_WINDOW_MS),
			Math.min(nowMs, occurredAt + PULL_WINDOW_MS),
			signal,
			{ transactionId, reference, occurredAt, amount },
		);
		if (!verifiedTransfers) return null;
		const [verifiedTransfer] = verifiedTransfers;
		if (!verifiedTransfer)
			throw new Error("The Paybill receipt is not yet available from Daraja.");
		return verifiedTransfer;
	}

	const reconciliation: ReconciliationPort = {
		...schedule,
		async scan(window, signal) {
			signal.throwIfAborted();
			const windowStartMs = window.from.getTime();
			const windowEndMs = window.to.getTime();
			const nowMs = Date.now();
			if (
				windowStartMs % 1000 !== 0 ||
				windowEndMs % 1000 !== 0 ||
				windowStartMs >= windowEndMs ||
				windowEndMs - windowStartMs > schedule.windowMs ||
				windowStartMs < nowMs - PULL_HISTORY_MS ||
				windowEndMs > nowMs
			)
				throw new RangeError("Invalid Paybill recovery window.");
			const verifiedTransfers = await readWindow(
				windowStartMs,
				windowEndMs,
				signal,
			);
			if (!verifiedTransfers)
				throw new Error("Daraja returned invalid Paybill records.");
			return verifiedTransfers;
		},
	};
	return { verifyTransfer, reconciliation: Object.freeze(reconciliation) };
}

export function createPaybill(connection: Connection) {
	return {
		callbacks: createC2B(connection),
		verification:
			connection.paybill === "pull" ? createPaybillPull(connection) : undefined,
	};
}
