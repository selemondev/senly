<script setup lang="ts">
import { usePopoverLabel } from "./popover-labels";

const id = usePopoverLabel("titleId");
</script>

<template>
	<h2 :id="id" data-slot="popover-title" class="senly-popover__title">
		<slot />
	</h2>
</template>
