<script setup lang="ts">
import { ComboboxLabel } from "reka-ui";
</script>

<template>
	<ComboboxLabel data-slot="combobox-group-label" class="senly-select__label">
		<slot />
	</ComboboxLabel>
</template>
