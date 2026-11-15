const SKIPPED_HEADERS: ReadonlySet<string> = new Set([
	"host",
	"content-length",
	"connection",
	"accept-encoding",
]);

const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

export const callbackCurl = (callback: {
	route: string;
	headers: Readonly<Record<string, string>>;
	body: unknown;
}): string => {
	const path = callback.route.startsWith("/")
		? callback.route
		: `/${callback.route}`;
	const safePath = path.replace(/["\\$`]/g, "\\$&");
	const lines = [`curl -X POST "$SENLY_URL${safePath}"`];
	for (const [name, value] of Object.entries(callback.headers)) {
		if (SKIPPED_HEADERS.has(name.toLowerCase())) continue;
		lines.push(`  -H ${quote(`${name}: ${value}`)}`);
	}
	if (callback.body !== null && callback.body !== undefined) {
		const text =
			typeof callback.body === "string"
				? callback.body
				: JSON.stringify(callback.body);
		lines.push(`  --data-raw ${quote(text)}`);
	}
	return lines.join(" \\\n");
};
