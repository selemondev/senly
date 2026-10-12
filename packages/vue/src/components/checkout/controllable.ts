import type { WritableComputedRef } from "vue";
import { computed, nextTick, shallowRef } from "vue";

/**
 * React's value/defaultValue/onChange contract: a passed prop is never changed locally, only reported
 * through `notify`; internal state, seeded from `initial`, is used only while the prop is undefined.
 */
export function useControllable<T>(
	prop: () => T | undefined,
	initial: T,
	notify: (next: T) => void,
	{ notifyUnchanged = false }: { notifyUnchanged?: boolean } = {},
): WritableComputedRef<T> {
	const inner = shallowRef<T>(initial);
	const value = computed<T>({
		get: () => {
			const controlled = prop();
			return controlled === undefined ? inner.value : controlled;
		},
		set: (next) => {
			if (!notifyUnchanged && Object.is(next, value.value)) return;
			if (prop() === undefined) inner.value = next;
			notify(next);
		},
	});
	return value;
}

/**
 * Restores an input's DOM value after an edit the owner did not accept. Vue only patches `value`
 * when the bound value changes, so a controlled input would otherwise keep the rejected text.
 */
export async function resyncInput(
	input: HTMLInputElement,
	current: () => string,
) {
	await nextTick();
	if (input.value !== current()) input.value = current();
}
