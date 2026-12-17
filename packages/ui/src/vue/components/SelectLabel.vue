<script setup lang="ts">
import { SelectLabel } from "reka-ui";
</script>

<template>
	<SelectLabel
		data-slot="select-label"
		aria-hidden="true"
		class="senly-select__label"
	>
		<slot />
	</SelectLabel>
</template>
