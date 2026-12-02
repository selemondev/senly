<script setup lang="ts">
import type { HTMLAttributes } from "vue";

export type InputGroupProps = HTMLAttributes;
</script>

<template>
	<div role="group" data-slot="input-group" class="senly-input-group">
		<slot />
	</div>
</template>
