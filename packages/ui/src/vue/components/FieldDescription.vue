<script setup lang="ts">
import { FieldDescription } from "reka-ui";
</script>

<template>
	<FieldDescription
		as="p"
		data-slot="field-description"
		class="senly-field__description"
	>
		<slot />
	</FieldDescription>
</template>
