import type { Ref } from "vue";
import { computed, nextTick, onScopeDispose, shallowRef, watch } from "vue";

import type { TransitionStatus } from "./transition-status";

export function usePanelPresence(
	open: Readonly<Ref<boolean>>,
	element: () => HTMLElement | null,
) {
	const present = shallowRef(open.value);
	const status = shallowRef<TransitionStatus>();
	const height = shallowRef<number>();
	let frame = 0;
	let run = 0;

	const settle = (token: number, done: () => void) => {
		const finish = () => {
			if (token === run) done();
		};
		const animations = element()?.getAnimations() ?? [];
		void Promise.all(animations.map((animation) => animation.finished)).then(
			finish,
			finish,
		);
	};

	watch(open, (isOpen) => {
		run += 1;
		const token = run;
		cancelAnimationFrame(frame);
		if (isOpen) {
			present.value = true;
			status.value = "starting";
			void nextTick(() => {
				const node = element();
				if (token !== run || !node) return;
				height.value = node.scrollHeight;
				frame = requestAnimationFrame(() => {
					status.value = undefined;
					void nextTick(() =>
						settle(token, () => {
							height.value = undefined;
						}),
					);
				});
			});
			return;
		}
		height.value = element()?.scrollHeight;
		frame = requestAnimationFrame(() => {
			status.value = "ending";
			void nextTick(() =>
				settle(token, () => {
					present.value = false;
					status.value = undefined;
					height.value = undefined;
				}),
			);
		});
	});

	onScopeDispose(() => cancelAnimationFrame(frame));

	const size = computed(() =>
		height.value === undefined ? "auto" : `${height.value}px`,
	);

	return { present, status, size };
}
