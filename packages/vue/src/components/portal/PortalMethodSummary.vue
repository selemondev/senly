<script setup lang="ts">
import { portalMethodLabel } from "@senly/billing-core";

import RenderNode from "../../internal/RenderNode";
import { PhoneIcon } from "./customer-portal-icons";
import type { CustomerPortalPaymentMethod } from "./customer-portal-types";

defineProps<{ method: CustomerPortalPaymentMethod }>();
</script>

<template>
	<span
		class="senly-customer-portal__method-icon"
		:data-logo="method.network?.logo ? '' : undefined"
	>
		<RenderNode
			v-if="method.network?.logo != null"
			:node="method.network.logo"
		/>
		<PhoneIcon v-else />
	</span>
	<span class="senly-customer-portal__method-text">
		<span class="senly-customer-portal__method-label"
			>{{ portalMethodLabel(method) }}<slot name="badge"
		/></span>
		<span v-if="method.detail" class="senly-customer-portal__muted">{{
			method.detail
		}}</span>
	</span>
</template>
