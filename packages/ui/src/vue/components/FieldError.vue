<script setup lang="ts">
import type { FieldErrorProps } from "reka-ui";
import { FieldError, useForwardProps } from "reka-ui";

import { ErrorIcon } from "./icons";

const props = defineProps<FieldErrorProps>();
const forwarded = useForwardProps(props);
</script>

<template>
	<FieldError
		v-slot="{ errors }"
		v-bind="forwarded"
		data-slot="field-error"
		class="senly-field__error"
	>
		<template v-if="$slots.default">
			<ErrorIcon class="senly-field__error-icon" />
			<span><slot /></span>
		</template>
		<template v-else>{{ errors.join(" ") }}</template>
	</FieldError>
</template>
