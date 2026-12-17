import type { Ref } from "vue";
import { computed } from "vue";

import { useTransitionStatus } from "./transition-status";

export function usePopupState(
	open: Ref<boolean>,
	element: () => HTMLElement | null,
) {
	const status = useTransitionStatus(open, element);
	const attrs = computed(() => ({
		"data-open": open.value ? "" : undefined,
		"data-closed": open.value ? undefined : "",
		"data-starting-style": status.value === "starting" ? "" : undefined,
		"data-ending-style": status.value === "ending" ? "" : undefined,
	}));
	const forceMount = computed(() =>
		status.value === "ending" ? true : undefined,
	);
	return { attrs, forceMount };
}
