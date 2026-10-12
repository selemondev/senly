import type { Ref } from "vue";
import { nextTick, onScopeDispose, shallowRef, watch } from "vue";

export type TransitionStatus = "starting" | "ending" | undefined;

/**
 * Mirrors Base UI's `data-starting-style` / `data-ending-style` lifecycle so
 * @senly/ui's transition CSS runs. `ending` holds until the element's CSS
 * transitions finish; callers keep the element mounted while it is set.
 */
export function useTransitionStatus(
	open: Ref<boolean>,
	element: () => HTMLElement | null,
): Ref<TransitionStatus> {
	const status = shallowRef<TransitionStatus>();
	let frame = 0;

	const settle = () => {
		if (!open.value) status.value = undefined;
	};

	watch(open, (isOpen) => {
		cancelAnimationFrame(frame);
		if (isOpen) {
			status.value = "starting";
			void nextTick(() => {
				// Without a style read here the attribute can be removed before the first style pass, so no transition runs.
				element()?.getBoundingClientRect();
				frame = requestAnimationFrame(() => {
					if (open.value) status.value = undefined;
				});
			});
			return;
		}
		status.value = "ending";
		void nextTick(() => {
			const animations = element()?.getAnimations({ subtree: true }) ?? [];
			void Promise.all(animations.map((animation) => animation.finished)).then(
				settle,
				settle,
			);
		});
	});

	onScopeDispose(() => cancelAnimationFrame(frame));

	return status;
}
