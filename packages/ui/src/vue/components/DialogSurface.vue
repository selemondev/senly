<script setup lang="ts">
import type { DialogContentEmits } from "reka-ui";
import {
	AlertDialogContent,
	DialogClose,
	DialogContent,
	DialogOverlay,
	DialogPortal,
	injectDialogRootContext,
	useEmitAsProps,
} from "reka-ui";

import { XIcon } from "./icons";
import { usePopupState } from "./popup-state";

defineOptions({ inheritAttrs: false });
const props = defineProps<{
	part: string;
	surface: string;
	alert?: boolean;
	showClose?: boolean;
	side?: string;
	handle?: boolean;
}>();
const emits = defineEmits<DialogContentEmits>();
const listeners = useEmitAsProps(emits);

const root = injectDialogRootContext();
const { attrs, forceMount } = usePopupState(root.open, () =>
	document.getElementById(root.contentId),
);
const Content = props.alert ? AlertDialogContent : DialogContent;
</script>

<template>
	<DialogPortal>
		<DialogOverlay
			:force-mount="forceMount"
			:data-slot="`${part}-backdrop`"
			:class="`${surface}__backdrop`"
			role="presentation"
			v-bind="attrs"
		/>
		<component
			:is="Content"
			:force-mount="forceMount"
			:data-slot="`${part}-content`"
			:data-side="side"
			:class="[surface, side === undefined ? undefined : `${surface}--${side}`]"
			v-bind="{ ...attrs, ...listeners, ...$attrs }"
		>
			<div v-if="handle" class="senly-drawer__handle" aria-hidden="true" />
			<slot />
			<DialogClose
				v-if="showClose"
				:data-slot="`${part}-close`"
				:class="`${surface}__close`"
				aria-label="Close"
			>
				<XIcon />
			</DialogClose>
		</component>
	</DialogPortal>
</template>
