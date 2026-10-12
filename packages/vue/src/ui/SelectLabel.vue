<script setup lang="ts">
import { SelectLabel } from "reka-ui";
</script>

<template>
	<!-- The group is already labelled by this element, so it is hidden to avoid a second announcement, as in Base UI. -->
	<SelectLabel
		data-slot="select-label"
		aria-hidden="true"
		class="senly-select__label"
	>
		<slot />
	</SelectLabel>
</template>
