import { sms } from "./standalone";

export async function sendReceipt(to: string, invoiceId: string, text: string) {
	const result = await sms.send({
		to,
		text,
		idempotencyKey: `receipt:${invoiceId}`,
	});
	return result;
}
