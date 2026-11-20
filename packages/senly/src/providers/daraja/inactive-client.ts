import { markRequestNotSent } from "./initiation-outcome";
import type { DarajaClient } from "./types";

const SENDING_METHODS = [
	"stkPush",
	"stkQuery",
	"registerC2BUrls",
	"simulateC2B",
	"registerPullUrls",
	"pullTransactions",
	"transactionStatusQuery",
	"reversalRequest",
	"b2cPayment",
	"accountBalance",
] as const satisfies readonly (keyof DarajaClient)[];

export const refuseDarajaRequests = (
	client: DarajaClient,
	refusal: () => Error,
): DarajaClient => {
	const refuse = async (): Promise<never> => {
		const error = refusal();
		markRequestNotSent(error);
		throw error;
	};
	return {
		...client,
		...Object.fromEntries(SENDING_METHODS.map((name) => [name, refuse])),
	};
};
