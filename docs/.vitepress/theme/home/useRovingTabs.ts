import { nextTick } from "vue";

/** Arrow/Home/End keyboard handling for a tablist with a roving tabindex; arrows wrap. */
export function useRovingTabs(count: number, select: (index: number) => void) {
	const tabs: (HTMLButtonElement | null)[] = [];

	function onKeydown(event: KeyboardEvent, index: number) {
		const last = count - 1;
		let next: number;
		switch (event.key) {
			case "ArrowRight":
				next = index === last ? 0 : index + 1;
				break;
			case "ArrowLeft":
				next = index === 0 ? last : index - 1;
				break;
			case "Home":
				next = 0;
				break;
			case "End":
				next = last;
				break;
			default:
				return;
		}
		event.preventDefault();
		select(next);
		nextTick(() => tabs[next]?.focus());
	}

	return { tabs, onKeydown };
}
