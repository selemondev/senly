<script setup lang="ts">
import type { CustomerPortalCustomer } from "@senly/billing-core";

defineProps<{ customer: CustomerPortalCustomer }>();
</script>

<template>
	<span class="senly-customer-portal__customer">
		<span class="senly-customer-portal__customer-name" :title="customer.name">{{
			customer.name
		}}</span>
		<span class="senly-customer-portal__muted" :title="customer.email">{{
			customer.email
		}}</span>
	</span>
</template>
