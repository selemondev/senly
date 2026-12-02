<script setup lang="ts">
import { Separator } from "reka-ui";

export interface SeparatorProps {
	orientation?: "horizontal" | "vertical";
}

withDefaults(defineProps<SeparatorProps>(), { orientation: "horizontal" });
</script>

<template>
	<Separator
		:orientation="orientation"
		:aria-orientation="orientation"
		data-slot="separator"
		class="senly-separator"
	/>
</template>
