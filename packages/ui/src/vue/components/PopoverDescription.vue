<script setup lang="ts">
import { usePopoverLabel } from "./popover-labels";

const id = usePopoverLabel("descriptionId");
</script>

<template>
	<p
		:id="id"
		data-slot="popover-description"
		class="senly-popover__description"
	>
		<slot />
	</p>
</template>
