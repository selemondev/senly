<script setup lang="ts">
import type { ToastObject } from "reka-ui";
import {
	injectToastProviderContext,
	ToastAction,
	ToastClose,
	ToastDescription,
	ToastRoot,
	ToastTitle,
} from "reka-ui";
import type { FunctionalComponent } from "vue";
import { computed, shallowRef, useId } from "vue";

import Button from "./Button.vue";
import {
	ErrorIcon,
	InfoIcon,
	SpinnerIcon,
	SuccessIcon,
	WarningIcon,
	XIcon,
} from "./icons";
import { usePopupState } from "./popup-state";
import type { ToastData, ToastType } from "./toast-store";
import ToastText from "./ToastText.vue";

const props = defineProps<{ toast: ToastObject<ToastData> }>();

const STATUS_ICONS: Record<ToastType, FunctionalComponent> = {
	success: SuccessIcon,
	error: ErrorIcon,
	warning: WarningIcon,
	info: InfoIcon,
	loading: SpinnerIcon,
};

const provider = injectToastProviderContext();
const root = shallowRef<{ $el: unknown }>();
const open = computed(() => props.toast.open);
const { attrs, forceMount } = usePopupState(open, () => {
	const element = root.value?.$el;
	return element instanceof HTMLElement ? element : null;
});
const kind = computed(() => props.toast.data?.kind);
const type = computed(() =>
	kind.value === undefined || kind.value === "neutral" ? undefined : kind.value,
);
const icon = computed(() =>
	type.value === undefined ? undefined : STATUS_ICONS[type.value],
);
const behind = computed(
	() =>
		provider.toastStore.toasts.value
			.filter((item) => item.open)
			.findIndex((item) => item.id === props.toast.id) > 0,
);
const swiped = shallowRef(false);
const high = computed(() => props.toast.data?.priority === "high");
const titleId = useId();
const descriptionId = useId();
const stackVars = {
	"--toast-index": "var(--reka-toast-index)",
	"--toast-offset-y": "var(--reka-toast-offset-y)",
	"--toast-height": "var(--reka-toast-height)",
	"--toast-swipe-movement-x": "var(--reka-toast-swipe-move-x, 0px)",
	"--toast-swipe-movement-y": "var(--reka-toast-swipe-move-y, 0px)",
};
</script>

<template>
	<ToastRoot
		ref="root"
		as="div"
		:toast="toast"
		:force-mount="forceMount"
		data-slot="toast"
		class="senly-toast"
		:role="high ? 'alertdialog' : 'dialog'"
		aria-modal="false"
		:aria-labelledby="titleId"
		:aria-describedby="
			toast.data?.description === undefined ? undefined : descriptionId
		"
		:aria-hidden="high && !provider.focused.value ? 'true' : undefined"
		:style="stackVars"
		:data-type="type"
		:data-swipe-direction="swiped ? 'right' : undefined"
		:data-starting-style="attrs['data-starting-style']"
		:data-ending-style="attrs['data-ending-style']"
		@swipe-end="swiped = true"
		@swipe-cancel="swiped = false"
	>
		<div
			class="senly-toast__content"
			:data-behind="behind ? '' : undefined"
			:data-expanded="provider.expanded.value ? '' : undefined"
		>
			<component
				:is="icon"
				v-if="icon"
				data-slot="toast-icon"
				class="senly-toast__icon"
			/>
			<div class="senly-toast__body">
				<ToastTitle
					:id="titleId"
					as="h2"
					class="senly-toast__title"
					:data-type="type"
				>
					<ToastText :node="toast.data?.title" />
				</ToastTitle>
				<ToastDescription
					v-if="toast.data?.description !== undefined"
					:id="descriptionId"
					as="p"
					class="senly-toast__description"
					:data-type="type"
				>
					<ToastText :node="toast.data.description" />
				</ToastDescription>
				<ToastAction v-if="toast.actionProps" as-child>
					<Button
						variant="outline"
						size="xs"
						class="senly-toast__action"
						:data-type="type"
					>
						{{ toast.actionProps.label }}
					</Button>
				</ToastAction>
			</div>
			<ToastClose
				class="senly-toast__close"
				:data-type="type"
				aria-label="Close notification"
				title="Close notification"
			>
				<XIcon />
			</ToastClose>
		</div>
	</ToastRoot>
</template>
