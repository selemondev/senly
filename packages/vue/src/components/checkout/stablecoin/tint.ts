export function tintStyle(
	tint: string | null,
): Record<string, string> | undefined {
	return tint ? { "--senly-stablecoin-tint": tint } : undefined;
}
