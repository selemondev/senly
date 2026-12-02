export function tooltipPosition(
	anchor: number,
	size: number,
	limit: number,
	offset: number,
): number {
	const after = anchor + offset;
	if (after + size <= limit) return after;
	return Math.max(anchor - size - offset, 0);
}
