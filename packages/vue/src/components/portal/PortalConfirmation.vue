<script setup lang="ts">
import { portalConfirmationFallback } from "@senly/billing-core";
import {
	AlertDialog,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/vue/alert-dialog";
import { Button } from "@senly/ui/vue/button";
import { onUnmounted, ref } from "vue";

const props = defineProps<{
	label: string;
	target: string;
	description: string;
	dismiss: string;
	disabled?: boolean;
	busy?: boolean;
}>();
const emit = defineEmits<{ confirm: [] }>();
const open = ref(false);
const trigger = ref<{ $el: HTMLButtonElement }>();
const keep = ref<{ $el: HTMLButtonElement }>();
let restore: (() => void) | undefined;
onUnmounted(() => restore?.());

function confirm() {
	if (!open.value || props.disabled) return;
	restore = portalConfirmationFallback(trigger.value?.$el);
	open.value = false;
	emit("confirm");
}
</script>

<template>
	<Button
		ref="trigger"
		size="sm"
		variant="destructive-outline"
		aria-haspopup="dialog"
		focusable-when-disabled
		:disabled="disabled"
		:aria-busy="busy || undefined"
		@click="open = true"
	>
		{{ label }}
	</Button>
	<AlertDialog v-model:open="open">
		<AlertDialogContent
			@open-auto-focus.prevent="keep?.$el.focus()"
			@close-auto-focus.prevent="trigger?.$el.focus()"
		>
			<AlertDialogHeader>
				<AlertDialogTitle>{{ label }} · {{ target }}</AlertDialogTitle>
				<AlertDialogDescription>{{ description }}</AlertDialogDescription>
			</AlertDialogHeader>
			<AlertDialogFooter>
				<Button ref="keep" size="sm" variant="outline" @click="open = false">{{
					dismiss
				}}</Button>
				<Button
					size="sm"
					variant="destructive"
					:disabled="disabled"
					@click="confirm"
				>
					{{ label }}
				</Button>
			</AlertDialogFooter>
		</AlertDialogContent>
	</AlertDialog>
</template>
