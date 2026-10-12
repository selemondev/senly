/** Roving focus in a horizontal tablist: arrows wrap, Home and End jump, other keys give null. */
export function nextTabIndex(
	key: string,
	current: number,
	count: number,
): number | null {
	switch (key) {
		case "ArrowRight":
			return (current + 1) % count;
		case "ArrowLeft":
			return (current - 1 + count) % count;
		case "Home":
			return 0;
		case "End":
			return count - 1;
		default:
			return null;
	}
}
