<script setup lang="ts">
import {
	type CustomerPortalAccess,
	type CustomerPortalLabels,
	fill,
	portalActivationsLine,
} from "@senly/billing-core";
import { buttonVariants } from "@senly/ui/vue/button";
import { CopyButton } from "@senly/ui/vue/copy-button";
import { useId } from "vue";

import { DownloadIcon, KeyIcon, LinkIcon } from "./customer-portal-icons";

defineProps<{
	access: CustomerPortalAccess;
	labels: CustomerPortalLabels;
}>();

const id = useId();
const linkClass = buttonVariants({ variant: "secondary", size: "sm" });
</script>

<template>
	<section
		v-if="access.licenseKeys?.length"
		class="senly-customer-portal__section"
		:aria-labelledby="`${id}-keys`"
	>
		<div class="senly-customer-portal__section-head">
			<h4 :id="`${id}-keys`" class="senly-customer-portal__label">
				{{ labels.licenseKeys }}
			</h4>
		</div>
		<ul class="senly-customer-portal__methods">
			<li
				v-for="item in access.licenseKeys"
				:key="item.id"
				class="senly-customer-portal__method"
			>
				<span class="senly-customer-portal__method-icon"><KeyIcon /></span>
				<span class="senly-customer-portal__method-text">
					<span class="senly-customer-portal__method-label">{{
						item.name
					}}</span>
					<span class="senly-customer-portal__muted">
						<span class="senly-customer-portal__key">{{ item.key }}</span>
						{{ " · " }}{{ portalActivationsLine(item, labels) }}
					</span>
				</span>
				<div class="senly-customer-portal__method-actions">
					<CopyButton
						:value="item.copyValue ?? item.key"
						:subject="`${item.name} license key`"
						variant="secondary"
						size="sm"
					>
						{{ labels.copyKey }}
					</CopyButton>
				</div>
			</li>
		</ul>
	</section>

	<section
		v-if="access.downloads?.length"
		class="senly-customer-portal__section"
		:aria-labelledby="`${id}-downloads`"
	>
		<div class="senly-customer-portal__section-head">
			<h4 :id="`${id}-downloads`" class="senly-customer-portal__label">
				{{ labels.downloads }}
			</h4>
		</div>
		<ul class="senly-customer-portal__methods">
			<li
				v-for="file in access.downloads"
				:key="file.id"
				class="senly-customer-portal__method"
			>
				<span class="senly-customer-portal__method-icon"><DownloadIcon /></span>
				<span class="senly-customer-portal__method-text">
					<span class="senly-customer-portal__method-label">{{
						file.name
					}}</span>
					<span v-if="file.detail" class="senly-customer-portal__muted">{{
						file.detail
					}}</span>
				</span>
				<div class="senly-customer-portal__method-actions">
					<a
						:class="linkClass"
						:href="file.href"
						download
						:aria-label="`${labels.download} ${file.name}`"
					>
						{{ labels.download }}
					</a>
				</div>
			</li>
		</ul>
	</section>

	<section
		v-if="access.communities?.length"
		class="senly-customer-portal__section"
		:aria-labelledby="`${id}-communities`"
	>
		<div class="senly-customer-portal__section-head">
			<h4 :id="`${id}-communities`" class="senly-customer-portal__label">
				{{ labels.communities }}
			</h4>
		</div>
		<ul class="senly-customer-portal__methods">
			<li
				v-for="community in access.communities"
				:key="community.id"
				class="senly-customer-portal__method"
			>
				<span class="senly-customer-portal__method-icon"><LinkIcon /></span>
				<span class="senly-customer-portal__method-text">
					<span class="senly-customer-portal__method-label">{{
						community.name
					}}</span>
					<span class="senly-customer-portal__muted">
						{{
							community.account
								? fill(labels.connectedAs, { account: community.account })
								: community.detail
						}}
					</span>
				</span>
				<div
					v-if="!community.account && community.connectUrl"
					class="senly-customer-portal__method-actions"
				>
					<a
						:class="linkClass"
						:href="community.connectUrl"
						:aria-label="`${labels.connect} ${community.name}`"
					>
						{{ labels.connect }}
					</a>
				</div>
			</li>
		</ul>
	</section>
</template>
