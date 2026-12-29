export function isText(value: unknown): value is string {
	// oxlint-disable-next-line anti-slop/no-runtime-typeof -- Provider inputs can also come from JavaScript.
	return typeof value === "string" && value.trim().length > 0;
}

export function isHttpsRedirect(value: string) {
	const url = URL.parse(value);
	return (
		url?.protocol === "https:" &&
		/^https:\/\/[^/\\\s@?#]+(?:[/?#]|$)/i.test(value) &&
		!/[\s\\]/.test(value) &&
		!url.username &&
		!url.password
	);
}
