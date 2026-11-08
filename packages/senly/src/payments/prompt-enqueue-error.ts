export class PaymentPromptEnqueueError extends Error {
	constructor(cause: unknown) {
		super("The payment prompt job could not be queued", { cause });
		this.name = "PaymentPromptEnqueueError";
	}
}
