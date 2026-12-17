import type { WebhookEndpointListRow } from "../../../../src/lanes/domain/contract";

const LOCAL_HOST =
	/^(localhost|127\.|10\.|192\.168\.|\[?::1\]?$)|\.(local|localhost)$/;
const TUNNEL_HOST =
	/(^|\.)(ngrok\.io|ngrok-free\.app|ngrok\.app|trycloudflare\.com|loca\.lt|localtunnel\.me|serveo\.net|lhr\.life)$/;

export const endpointUrlHint = (
	endpoint: Pick<WebhookEndpointListRow, "url" | "lastDelivery">,
): string | null => {
	let host: string;
	try {
		host = new URL(endpoint.url).hostname;
	} catch {
		return null;
	}
	if (LOCAL_HOST.test(host)) {
		return "Local address, reachable only from this machine";
	}
	if (TUNNEL_HOST.test(host)) {
		const last = endpoint.lastDelivery;
		return last !== null &&
			(last.status === "FAILED" || last.status === "RETRYING")
			? "Tunnel address, the tunnel may have expired"
			: "Tunnel address";
	}
	return null;
};

export const payloadStyleHint = (style: string): string | null => {
	switch (style.toUpperCase()) {
		case "SNAPSHOT":
			return "Each delivery carries the full event data.";
		case "THIN":
			return "Each delivery carries only the object type and ID. The receiver fetches the object through the API.";
		default:
			return null;
	}
};
