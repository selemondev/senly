<script setup lang="ts">
import { inject, onMounted, onScopeDispose, shallowRef, watch } from "vue";

import type { ImageLoadingStatus } from "./avatar-context";
import { avatarStatusKey } from "./avatar-context";

export interface AvatarImageProps {
	src?: string;
	referrerPolicy?: ReferrerPolicy;
	crossOrigin?: "anonymous" | "use-credentials" | "";
}

const props = defineProps<AvatarImageProps>();
const emit = defineEmits<{
	loadingStatusChange: [status: ImageLoadingStatus];
}>();

const status = inject(avatarStatusKey, shallowRef<ImageLoadingStatus>("idle"));
let image: HTMLImageElement | undefined;

function release() {
	if (!image) return;
	image.onload = null;
	image.onerror = null;
	image = undefined;
}

function settle(next: ImageLoadingStatus) {
	status.value = next;
	emit("loadingStatusChange", next);
}

function load(
	src: string | undefined,
	referrerPolicy: ReferrerPolicy | undefined,
	crossOrigin: AvatarImageProps["crossOrigin"],
) {
	release();
	if (!src) {
		settle("error");
		return;
	}
	const next = new window.Image();
	image = next;
	next.onload = () => settle("loaded");
	next.onerror = () => settle("error");
	if (referrerPolicy) next.referrerPolicy = referrerPolicy;
	next.crossOrigin = crossOrigin ?? null;
	settle("loading");
	next.src = src;
	if (next.complete) settle(next.naturalWidth > 0 ? "loaded" : "error");
}

onMounted(() => load(props.src, props.referrerPolicy, props.crossOrigin));

watch(
	() => [props.src, props.referrerPolicy, props.crossOrigin] as const,
	([src, referrerPolicy, crossOrigin]) =>
		load(src, referrerPolicy, crossOrigin),
);

onScopeDispose(() => {
	release();
	status.value = "idle";
});
</script>

<template>
	<img
		v-if="status === 'loaded'"
		:src="src"
		:referrerpolicy="referrerPolicy"
		:crossorigin="crossOrigin"
		data-slot="avatar-image"
		class="senly-avatar__image"
	/>
</template>
