import { DARAJA_CALLBACK_IPS } from "./phone";

export function darajaRelayPolicy(extra: readonly string[]) {
	return {
		delivery: "queue" as const,
		allowedIps: [...new Set([...DARAJA_CALLBACK_IPS, ...extra])],
		responseBody: JSON.stringify({ ResultCode: 0, ResultDesc: "Accepted" }),
		label: "Daraja",
	};
}
