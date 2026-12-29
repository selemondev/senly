import type { CallbackEvent, CallbackRequest, TransferFact } from "../../index";
import { buildC2BValidationResponse, parseC2BCallbackBody } from "../contracts";
import {
	isAllowedCallbackIp,
	RECEIPT_NUMBER_PATTERN,
} from "../protocol/callbacks";
import { readDarajaBody } from "../protocol/json";
import { validPaybillAmount } from "../protocol/money";
import { formatTimestamp } from "../protocol/time";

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
