import { sms } from "./standalone";

export async function checkReceipt(id: string) {
	const message = await sms.messages.retrieve(id, { refresh: true });
	const attempts = await sms.messages.attempts(id);
	return { message, attempts };
}
