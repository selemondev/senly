<script setup lang="ts">
import type { HTMLAttributes } from "vue";

export type InputGroupTextProps = HTMLAttributes;
</script>

<template>
	<span data-slot="input-group-text" class="senly-input-group__text">
		<slot />
	</span>
</template>
