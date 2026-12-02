import type { Ref } from "vue";
import { nextTick, onScopeDispose, shallowRef, watch } from "vue";

export type TransitionStatus = "starting" | "ending" | undefined;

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
