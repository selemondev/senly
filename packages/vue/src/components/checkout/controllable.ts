import type { WritableComputedRef } from "vue";
import { computed, nextTick, shallowRef } from "vue";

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

export async function resyncInput(
	input: HTMLInputElement,
	current: () => string,
) {
	await nextTick();
	if (input.value !== current()) input.value = current();
}
