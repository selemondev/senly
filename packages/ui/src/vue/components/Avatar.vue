<script setup lang="ts">
import { provide, shallowRef } from "vue";

import type { ImageLoadingStatus } from "./avatar-context";
import { avatarStatusKey } from "./avatar-context";

provide(avatarStatusKey, shallowRef<ImageLoadingStatus>("idle"));
</script>

<template>
	<span data-slot="avatar" class="senly-avatar"><slot /></span>
</template>
