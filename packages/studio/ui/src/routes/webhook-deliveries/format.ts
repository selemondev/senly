const shellQuote = (value: string): string =>
	`'${value.replaceAll("'", "'\\''")}'`;

export const deliveryCurl = ({
	url,
	headers,
	payload,
}: {
	url: string;
	headers: Readonly<Record<string, string>>;
	payload: unknown;
}): string => {
	const lines = [
		`curl -X POST ${shellQuote(url)}`,
		...Object.entries(headers).map(
			([name, value]) => `  -H ${shellQuote(`${name}: ${value}`)}`,
		),
		`  --data-raw ${shellQuote(JSON.stringify(payload))}`,
	];
	return lines.join(" \\\n");
};

export type DeliveryFailure = { title: string; reason: string };

export const deliveryFailure = ({
	status,
	statusCode,
	error,
	host,
}: {
	status: string;
	statusCode: number | null;
	error: string | null;
	host: string;
}): DeliveryFailure | null => {
	if (status !== "FAILED" && status !== "RETRYING") return null;
	const title =
		status === "RETRYING" ? "The last attempt failed" : "The delivery failed";
	const text = error ?? "";
	if (/ECONNREFUSED/i.test(text)) {
		return {
			title,
			reason: `Connection refused: nothing is listening at ${host}. Start the server or fix the URL.`,
		};
	}
	if (/ENOTFOUND|EAI_AGAIN/i.test(text)) {
		return {
			title,
			reason: `The host name in ${host} could not be found. Check the endpoint URL.`,
		};
	}
	if (/timed? ?out|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT/i.test(text)) {
		return {
			title,
			reason: `${host} did not answer in time. Check that the endpoint responds quickly.`,
		};
	}
	if (statusCode === 401 || statusCode === 403) {
		return {
			title,
			reason: `${host} answered ${statusCode}. The endpoint rejected the request; check its signature verification and the signing secret.`,
		};
	}
	if (statusCode === 404) {
		return {
			title,
			reason: `${host} answered 404. The path does not exist on that server; check the endpoint URL.`,
		};
	}
	if (statusCode === 429) {
		return {
			title,
			reason: `${host} answered 429. The endpoint is rate limiting requests.`,
		};
	}
	if (statusCode !== null && statusCode >= 500) {
		return {
			title,
			reason: `${host} answered ${statusCode}. The endpoint had a server error; check its logs.`,
		};
	}
	if (statusCode !== null) {
		return {
			title,
			reason: `${host} answered ${statusCode}. Any 2xx answer counts as delivered.`,
		};
	}
	if (/fetch failed/i.test(text)) {
		return {
			title,
			reason: `The request never reached ${host}. Check that the server is running and reachable.`,
		};
	}
	return {
		title,
		reason: text === "" ? "No error message was recorded." : text,
	};
};
