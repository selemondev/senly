import * as z from "zod";

import type {
	CallbackEvent,
	CallbackRequest,
	FinalTransfer,
	ReconciliationPort,
	TransferFact,
} from "../index";
import { type createDarajaClient, DARAJA_CALL_TIMEOUT_MS } from "./client";
import {
	PULL_EMPTY_RESPONSE_CODE,
	buildC2BValidationResponse,
	DARAJA_RECEIPT_NUMBER_PATTERN,
	parseC2BCallbackBody,
} from "./contracts";
import {
	DARAJA_MAX_TRANSACTION_MINOR_UNITS,
	formatDarajaTimestamp,
	formatDarajaPullWindowDate,
	KES_MINOR_UNITS_PER_SHILLING,
	isAllowedDarajaCallbackIp,
} from "./protocol";
import type { PullTransactionsResponse } from "./types";

const payable = (amount: bigint) =>
	amount > 0n &&
	amount <= BigInt(DARAJA_MAX_TRANSACTION_MINOR_UNITS) &&
	amount % BigInt(KES_MINOR_UNITS_PER_SHILLING) === 0n;

export function createC2B({
	account,
	sourceIps,
}: {
	account: string;
	sourceIps: readonly string[];
}) {
	function transfer(request: CallbackRequest): TransferFact | null {
		if (
			!request.sourceIp ||
			!isAllowedDarajaCallbackIp(request.sourceIp, sourceIps)
		)
			return null;
		const data = parseC2BCallbackBody(
			JSON.parse(
				new TextDecoder("utf-8", { fatal: true }).decode(request.body),
			),
		);
		const occurredAt = new Date(data.transaction_at * 1000);
		if (
			data.business_short_code !== account ||
			!/^pay\s*bill$/i.test(data.transaction_type) ||
			!DARAJA_RECEIPT_NUMBER_PATTERN.test(data.transaction_id) ||
			formatDarajaTimestamp(occurredAt.getTime()) !== data.transaction_time ||
			!data.bill_ref_number ||
			!data.msisdn
		)
			return null;
		return {
			kind: "transfer",
			trust: "seen",
			transactionId: data.transaction_id,
			receipt: data.transaction_id,
			account,
			reference: data.bill_ref_number,
			occurredAt,
			network: "mpesa",
			asset: "KES",
			value: {
				currency: "KES",
				baseUnits: BigInt(data.transaction_amount),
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
				return payable(fact.value.baseUnits)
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
	client: Pick<
		ReturnType<typeof createDarajaClient>,
		"pullTransactions" | "parsePullTransactions"
	>,
) {
	async function readWindow(
		from: number,
		to: number,
		signal: AbortSignal,
		target?: {
			transactionId: string;
			reference: string;
			occurredAt: number;
			amount: bigint;
		},
	): Promise<FinalTransfer[] | null> {
		const window = {
			short_code: account,
			start_date: formatDarajaPullWindowDate(from),
			end_date: formatDarajaPullWindowDate(to),
		};
		const deadline = AbortSignal.any([
			signal,
			AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS),
		]);
		let offset = 0;
		const seen = new Set<string>();
		const proofs: FinalTransfer[] = [];
		for (let count = 0; count < PULL_MAX_PAGES; count++) {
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
				return proofs;
			const rows = pullRows.safeParse(response.Response);
			if (
				!rows.success ||
				rows.data.length !== page.total_returned ||
				page.transactions.length !== page.total_returned
			)
				return null;
			if (rows.data.length === 0) return proofs;
			for (const [index, row] of rows.data.entries()) {
				const item = page.transactions[index];
				if (
					!item ||
					!item.transaction_id ||
					seen.has(item.transaction_id) ||
					!consistentPullFields(row, account, "1000")
				)
					return null;
				seen.add(item.transaction_id);
				const transactionId = item.transaction_id;
				if (target && transactionId !== target.transactionId) continue;
				if (!target) {
					if (
						!item.transaction_type ||
						row.transactiontype !== item.transaction_type
					)
						return null;
					if (item.transaction_type !== "c2b-pay-bill-debit") continue;
				}
				const reference = item.bill_ref_number;
				const baseUnits = BigInt(item.amount);
				if (
					row.transactionId !== transactionId ||
					!DARAJA_RECEIPT_NUMBER_PATTERN.test(transactionId) ||
					!reference ||
					row.billreference !== reference ||
					item.transaction_type !== "c2b-pay-bill-debit" ||
					!timestamp.safeParse(item.trx_date).success ||
					item.transaction_at === null ||
					item.transaction_at < from ||
					item.transaction_at > to ||
					(target &&
						(reference !== target.reference ||
							item.transaction_at !== target.occurredAt ||
							baseUnits !== target.amount))
				)
					return null;
				proofs.push({
					kind: "transfer",
					trust: "final",
					receipt: transactionId,
					transactionId,
					account,
					reference,
					occurredAt: new Date(item.transaction_at),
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
		const now = Date.now();
		if (
			input.kind !== "transfer" ||
			input.trust !== "seen" ||
			input.origin != null ||
			input.account !== account ||
			input.receipt !== transactionId ||
			!DARAJA_RECEIPT_NUMBER_PATTERN.test(transactionId) ||
			!reference?.trim() ||
			input.network !== "mpesa" ||
			input.asset !== "KES" ||
			input.value.currency !== "KES" ||
			input.value.decimals !== 2 ||
			!payable(amount) ||
			!Number.isSafeInteger(occurredAt) ||
			occurredAt % 1000 !== 0 ||
			occurredAt > now ||
			occurredAt < now - PULL_HISTORY_MS
		)
			return null;
		const proofs = await readWindow(
			Math.max(now - PULL_HISTORY_MS, occurredAt - PULL_WINDOW_MS),
			Math.min(now, occurredAt + PULL_WINDOW_MS),
			signal,
			{ transactionId, reference, occurredAt, amount },
		);
		if (!proofs) return null;
		const [proof] = proofs;
		if (!proof)
			throw new Error("The Paybill receipt is not yet available from Daraja.");
		return proof;
	}

	const reconciliation: ReconciliationPort = {
		...schedule,
		async scan(window, signal) {
			signal.throwIfAborted();
			const from = window.from.getTime();
			const to = window.to.getTime();
			const now = Date.now();
			if (
				from % 1000 !== 0 ||
				to % 1000 !== 0 ||
				from >= to ||
				to - from > schedule.windowMs ||
				from < now - PULL_HISTORY_MS ||
				to > now
			)
				throw new RangeError("Invalid Paybill recovery window.");
			const proofs = await readWindow(from, to, signal);
			if (!proofs) throw new Error("Daraja returned invalid Paybill records.");
			return proofs;
		},
	};
	return { verifyTransfer, reconciliation: Object.freeze(reconciliation) };
}
