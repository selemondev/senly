import * as z from "zod";

import type {
	CallbackEvent,
	CallbackRequest,
	FinalTransfer,
	ReconciliationPort,
	TransferFact,
} from "../../index";
import {
	buildC2BValidationResponse,
	PULL_EMPTY_RESPONSE_CODE,
	parseC2BCallbackBody,
} from "../contracts";
import type { PaymentClient } from "../http/client";
import { CALL_TIMEOUT_MS } from "../http/endpoint";
import {
	isAllowedCallbackIp,
	RECEIPT_NUMBER_PATTERN,
} from "../protocol/callbacks";
import type { PullTransactionsResponse } from "../protocol/messages";
import {
	MAX_TRANSACTION_MINOR_UNITS,
	KES_MINOR_UNITS_PER_SHILLING,
} from "../protocol/money";
import { formatPullWindowDate, formatTimestamp } from "../protocol/time";

const isValidPaymentAmount = (amount: bigint) =>
	amount > 0n &&
	amount <= BigInt(MAX_TRANSACTION_MINOR_UNITS) &&
	amount % BigInt(KES_MINOR_UNITS_PER_SHILLING) === 0n;

export function createC2B({
	account,
	sourceIps,
}: {
	account: string;
	sourceIps: readonly string[];
}) {
	function transfer(request: CallbackRequest): TransferFact | null {
		if (!request.sourceIp || !isAllowedCallbackIp(request.sourceIp, sourceIps))
			return null;
		const payment = parseC2BCallbackBody(
			JSON.parse(
				new TextDecoder("utf-8", { fatal: true }).decode(request.body),
			),
		);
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
				return isValidPaymentAmount(fact.value.baseUnits)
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

const PULL_MAX_PAGES = 2_000;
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

export function createPaybillPull(
	account: string,
	client: Pick<PaymentClient, "pullTransactions" | "parsePullTransactions">,
) {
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
		let offset = 0;
		const seenTransactionIds = new Set<string>();
		const verifiedTransfers: FinalTransfer[] = [];
		for (let pageIndex = 0; pageIndex < PULL_MAX_PAGES; pageIndex++) {
			deadline.throwIfAborted();
			const response = await client.pullTransactions(
				{ ...window, offset },
				{ signal: deadline },
			);
			deadline.throwIfAborted();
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
				return verifiedTransfers;
			const rows = pullRows.safeParse(response.Response);
			if (
				!rows.success ||
				rows.data.length !== page.total_returned ||
				page.transactions.length !== page.total_returned
			)
				return null;
			if (rows.data.length === 0) return verifiedTransfers;
			for (const [index, row] of rows.data.entries()) {
				const transaction = page.transactions[index];
				if (
					!transaction ||
					!transaction.transaction_id ||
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
				if (!expectedTransfer) {
					if (
						!transaction.transaction_type ||
						row.transactiontype !== transaction.transaction_type
					)
						return null;
					if (transaction.transaction_type !== "c2b-pay-bill-debit") continue;
				}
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
			offset += page.total_returned;
		}
		throw new Error("Daraja exceeded the Paybill page limit.");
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
			!isValidPaymentAmount(amount) ||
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
