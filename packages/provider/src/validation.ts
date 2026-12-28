export function isText(value: unknown): value is string {
	// oxlint-disable-next-line anti-slop/no-runtime-typeof -- Provider inputs can also come from JavaScript.
	return typeof value === "string" && value.trim().length > 0;
}
