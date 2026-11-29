<script setup lang="ts">
import type { CheckoutClient } from "@senly/billing-core";

import { Checkout } from "../../src/components/checkout";

defineProps<{ client: CheckoutClient }>();
</script>

<template>
	<Checkout :client="client" />
	<Checkout
		:merchant="{ name: 'Acme' }"
		:product="{ name: 'Pro' }"
		price="KES 1,500"
		total="KES 1,500"
	/>
	<!-- @vue-expect-error -->
	<Checkout :product="{ name: 'Pro' }" price="KES 1,500" total="KES 1,500" />
	<!-- @vue-expect-error -->
	<Checkout :merchant="{ name: 'Acme' }" price="KES 1,500" total="KES 1,500" />
	<!-- @vue-expect-error -->
	<Checkout
		:merchant="{ name: 'Acme' }"
		:product="{ name: 'Pro' }"
		total="KES 1,500"
	/>
	<!-- @vue-expect-error -->
	<Checkout
		:merchant="{ name: 'Acme' }"
		:product="{ name: 'Pro' }"
		price="KES 1,500"
	/>
</template>
