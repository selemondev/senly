import type {
	PaymentIntentDetail,
	PaymentIntentStatus,
} from "../../../../src/lanes/domain/contract";
import { darajaResultMeaning } from "../../lib/daraja-results";

export type LifecycleStepId =
	| "created"
	| "sent"
	| "accepted"
	| "callback"
	| "receipt"
	| "invoice";

export type LifecycleState =
	| "done"
	| "current"
	| "pending"
	| "failed"
	| "skipped";

export type LifecycleStep = {
	id: LifecycleStepId;
	label: string;
	state: LifecycleState;
	at: string | null;
	note: string | null;
	waitingSince: string | null;
};

const TERMINAL: ReadonlySet<PaymentIntentStatus> = new Set([
	"SUCCEEDED",
	"FAILED",
	"CANCELED",
]);

const earliest = (times: ReadonlyArray<string>): string | null =>
	times.reduce<string | null>(
		(first, time) => (first === null || time < first ? time : first),
		null,
	);

export const intentResultCode = (
	detail: PaymentIntentDetail,
): string | null => {
	const stk = detail.callbacks.find(
		(callback) => callback.kind === "stk" && callback.resultCode !== null,
	);
	return stk?.resultCode ?? detail.intent.providerCode;
};

export const intentResultSentence = (
	detail: PaymentIntentDetail,
): string | null => {
	const code = intentResultCode(detail);
	if (code === null) return null;
	return darajaResultMeaning("stk", code);
};

export const lifecycleSteps = (
	detail: PaymentIntentDetail,
): LifecycleStep[] => {
	const { intent, callbacks, invoice } = detail;
	const terminal = TERMINAL.has(intent.status);
	const succeeded = intent.status === "SUCCEEDED";
	const sent = intent.checkoutRequestId !== null;
	const callbackAt = earliest(callbacks.map((callback) => callback.createdAt));
	const code = intentResultCode(detail);
	const meaning = intentResultSentence(detail);
	const resultFailed = code !== null && code !== "0";

	const steps: LifecycleStep[] = [
		{
			id: "created",
			label: "Created",
			state: "done",
			at: intent.createdAt,
			note: null,
			waitingSince: null,
		},
	];

	const requestRejected =
		intent.status === "FAILED" && !sent && callbackAt === null;
	steps.push({
		id: "sent",
		label: "Sent to Daraja",
		state: sent
			? "done"
			: requestRejected
				? "failed"
				: terminal
					? "skipped"
					: "current",
		at: null,
		note: requestRejected
			? (intent.failureMessage ?? "Daraja did not accept the request.")
			: null,
		waitingSince: null,
	});

	steps.push({
		id: "accepted",
		label: "Accepted",
		state: sent ? "done" : terminal ? "skipped" : "pending",
		at: null,
		note: null,
		waitingSince: null,
	});

	const callbackReceived = callbackAt !== null;
	const waiting = !callbackReceived && sent && intent.status === "PROCESSING";
	steps.push({
		id: "callback",
		label: "Callback received",
		state: callbackReceived
			? "done"
			: waiting
				? "current"
				: terminal || !sent
					? "skipped"
					: "pending",
		at: callbackAt,
		note: callbackReceived
			? resultFailed
				? (meaning ?? `Result ${code}`)
				: null
			: waiting && intent.callback === "none"
				? "No callback has arrived."
				: null,
		waitingSince: waiting ? intent.updatedAt : null,
	});

	const receiptRecorded = intent.receiptNumber !== null;
	steps.push({
		id: "receipt",
		label: "Receipt recorded",
		state: receiptRecorded
			? "done"
			: resultFailed || intent.status === "FAILED"
				? "failed"
				: terminal
					? "skipped"
					: "pending",
		at: receiptRecorded ? intent.completedAt : null,
		note: receiptRecorded ? intent.receiptNumber : null,
		waitingSince: null,
	});

	if (intent.invoiceId !== null) {
		const paid = invoice?.status.toUpperCase() === "PAID";
		steps.push({
			id: "invoice",
			label: "Invoice paid",
			state: paid
				? "done"
				: terminal && !succeeded
					? "skipped"
					: succeeded
						? "current"
						: "pending",
			at: paid ? (invoice?.paidAt ?? null) : null,
			note:
				!paid && succeeded
					? "Payment succeeded but the invoice is not paid."
					: null,
			waitingSince: null,
		});
	}
	return steps;
};
