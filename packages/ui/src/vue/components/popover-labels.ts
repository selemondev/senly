import type { InjectionKey, Ref } from "vue";
import { inject, onScopeDispose, useId } from "vue";

export interface PopoverLabels {
	titleId: Ref<string | undefined>;
	descriptionId: Ref<string | undefined>;
}

export const popoverLabelsKey: InjectionKey<PopoverLabels> =
	Symbol("PopoverLabels");

export function usePopoverLabel(kind: keyof PopoverLabels): string {
	const id = useId();
	const labels = inject(popoverLabelsKey, null);
	if (labels !== null) {
		labels[kind].value = id;
		onScopeDispose(() => {
			if (labels[kind].value === id) labels[kind].value = undefined;
		});
	}
	return id;
}
