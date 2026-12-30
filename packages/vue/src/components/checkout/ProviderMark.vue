<script setup lang="ts">
import type { CheckoutPaymentMethod } from "./types";

defineProps<{ provider: NonNullable<CheckoutPaymentMethod["provider"]> }>();
</script>

<template>
	<span
		class="senly-checkout__provider"
		:data-provider="provider.id"
		:data-method-icon="provider.methodIcon"
	>
		<span class="senly-checkout__provider-copy">
			<span>{{ provider.title }}</span>
			<span>{{ provider.description }}</span>
		</span>
		<span
			v-if="provider.cards"
			class="senly-checkout__cards"
			role="img"
			aria-label="Visa and Mastercard"
		/>
	</span>
</template>
