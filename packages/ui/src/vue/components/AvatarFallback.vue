<script setup lang="ts">
import { inject, onBeforeUnmount, onMounted, shallowRef } from "vue";

import type { ImageLoadingStatus } from "./avatar-context";
import { avatarStatusKey } from "./avatar-context";

export interface AvatarFallbackProps {
	/** Waits this many milliseconds before showing the fallback. */
	delay?: number;
}

const props = defineProps<AvatarFallbackProps>();
const status = inject(avatarStatusKey, shallowRef<ImageLoadingStatus>("idle"));
const ready = shallowRef(props.delay === undefined);

let timer = 0;

onMounted(() => {
	if (props.delay === undefined) return;
	timer = window.setTimeout(() => {
		ready.value = true;
	}, props.delay);
});

onBeforeUnmount(() => window.clearTimeout(timer));
</script>

<template>
	<span
		v-if="ready && status !== 'loaded'"
		data-slot="avatar-fallback"
		class="senly-avatar__fallback"
	>
		<slot />
	</span>
</template>
