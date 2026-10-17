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
	if (
		![gap, deck.top, deck.right, deck.bottom, deck.left].every(Number.isFinite)
	)
		return 0;
	const solid = obstacles.filter((box) =>
		[box.top, box.right, box.bottom, box.left].every(Number.isFinite),
	);
	let lift = 0;
	let raised = true;
	while (raised) {
		raised = false;
		for (const box of solid) {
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

const TOAST_AVOID_ATTRIBUTE = "data-senly-toast-avoid";

export type { Edges };
export { TOAST_AVOID_ATTRIBUTE, toastLift };
