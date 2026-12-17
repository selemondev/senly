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
			reason: `Connection refused: nothing is listening at ${host}`,
		};
	}
	if (/ENOTFOUND|EAI_AGAIN/i.test(text)) {
		return {
			title,
			reason: `The host name in ${host} could not be found`,
		};
	}
	if (/timed? ?out|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT/i.test(text)) {
		return {
			title,
			reason: `${host} did not answer in time`,
		};
	}
	if (statusCode === 401 || statusCode === 403) {
		return {
			title,
			reason: `${host} answered ${statusCode}`,
		};
	}
	if (statusCode === 404) {
		return {
			title,
			reason: `${host} answered 404`,
		};
	}
	if (statusCode === 429) {
		return {
			title,
			reason: `${host} answered 429`,
		};
	}
	if (statusCode !== null && statusCode >= 500) {
		return {
			title,
			reason: `${host} answered ${statusCode}`,
		};
	}
	if (statusCode !== null) {
		return {
			title,
			reason: `${host} answered ${statusCode}`,
		};
	}
	if (/fetch failed/i.test(text)) {
		return {
			title,
			reason: `The request never reached ${host}`,
		};
	}
	return {
		title,
		reason: text === "" ? "No error recorded" : text,
	};
};
