interface Edges {
	top: number;
	right: number;
	bottom: number;
	left: number;
}

function toastLift(
	deck: Edges,
	obstacles: readonly Edges[],
	gap: number,
): number {
	let lift = 0;
	let raised = true;
	while (raised) {
		raised = false;
		for (const box of obstacles) {
			if (
				box.right <= box.left ||
				box.bottom <= box.top ||
				box.left >= deck.right ||
				box.right <= deck.left ||
				box.top >= deck.bottom - lift + gap ||
				box.bottom <= deck.top - lift
			) {
				continue;
			}
			lift = deck.bottom - box.top + gap;
			raised = true;
		}
	}
	return lift;
}

export type { Edges };
export { toastLift };
