<script setup lang="ts">
import { ComboboxEmpty } from "reka-ui";
</script>

<template>
	<ComboboxEmpty data-slot="combobox-empty" class="senly-combobox__empty">
		<slot />
	</ComboboxEmpty>
</template>
