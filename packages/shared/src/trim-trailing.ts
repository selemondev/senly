export function trimTrailing(
	value: string,
	character: "/" | "." | "0",
): string {
	let end = value.length;
	while (end > 0 && value[end - 1] === character) end--;
	return value.slice(0, end);
}
