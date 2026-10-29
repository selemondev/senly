<script setup lang="ts">
import {
	createPrepaidMoneyFormat,
	DEFAULT_PREPAID_CREDITS_PRESETS,
	defaultPrepaidCreditsLabels,
	fill,
	initialPrepaidAmountChoice,
	initialPrepaidCustomAmount,
	parsePrepaidAmount,
	PREPAID_CUSTOM_AMOUNT,
	PREPAID_RECEIPT_DELAY_MS,
	prepaidApproveText,
	prepaidBalanceTone,
	prepaidDaysLeft,
	prepaidDaysLeftText,
	prepaidLowBalanceThreshold,
	prepaidSelectedAmount,
	mobileMoneyPhoneNumber,
	validateMobileMoneyPhone,
	validatePrepaidAmount,
} from "@senly/billing-core";
import type { AcceptableValue } from "reka-ui";
import { SelectRoot } from "reka-ui";
import {
	computed,
	onBeforeUnmount,
	onMounted,
	ref,
	shallowRef,
	useId,
	watch,
} from "vue";

import RenderNode from "../../internal/RenderNode";
import SelectContent from "../../ui/SelectContent.vue";
import SelectItem from "../../ui/SelectItem.vue";
import SelectTrigger from "../../ui/SelectTrigger.vue";
import SelectValue from "../../ui/SelectValue.vue";
import AnimatedNumber from "../portal/AnimatedNumber.vue";
import { resyncInput, useControllable } from "./controllable";
import { AlertIcon, CheckIcon, progressIcons } from "./icons";
import { defaultNetworks } from "./NetworkLogos";
import NetworkOption from "./NetworkOption";
import type {
	CheckoutNetwork,
	PrepaidCreditsLabels,
	PrepaidCreditsProps,
	PrepaidCreditsTopUpRequest,
} from "./types";

const props = withDefaults(defineProps<PrepaidCreditsProps>(), {
	baseline: undefined,
	dailyUsage: undefined,
	lowBalanceThreshold: undefined,
	presets: () => DEFAULT_PREPAID_CREDITS_PRESETS,
	defaultAmount: undefined,
	minAmount: undefined,
	maxAmount: undefined,
	networks: undefined,
	defaultNetwork: "",
	defaultPhoneNumber: "",
	status: "idle",
	onRetry: undefined,
	error: undefined,
	reference: undefined,
	history: undefined,
	format: undefined,
	locales: undefined,
	labels: undefined,
});

const emit = defineEmits<{
	"amount-change": [amount: number | null];
	"top-up": [request: PrepaidCreditsTopUpRequest];
	done: [];
	"update:network": [network: string];
	"network-change": [network: string];
	"update:phoneNumber": [phoneNumber: string];
	"phone-number-change": [phoneNumber: string];
}>();

const SubmitIcon = progressIcons("senly-prepaid-credits__submit");

const labels = computed<PrepaidCreditsLabels>(() => ({
	...defaultPrepaidCreditsLabels,
	...props.labels,
}));
const id = useId();
const titleId = `${id}-title`;
const formTitleId = `${id}-form-title`;
const historyTitleId = `${id}-history-title`;
const balanceLabelId = `${id}-balance-label`;
const statusId = `${id}-status`;
const customId = `${id}-custom`;
const customErrorId = `${id}-custom-error`;
const phoneId = `${id}-phone`;
const phoneErrorId = `${id}-phone-error`;
const networkLabelId = `${id}-network-label`;
const networkTriggerId = `${id}-network`;

const moneyFormat = computed(() =>
	createPrepaidMoneyFormat(props.locales, props.format),
);
const formatMoney = (value: number) => moneyFormat.value.formatMoney(value);

const choice = ref(
	initialPrepaidAmountChoice(props.presets, props.defaultAmount),
);
const customValue = ref(
	initialPrepaidCustomAmount(props.presets, props.defaultAmount),
);
const amount = computed(() =>
	prepaidSelectedAmount(choice.value, customValue.value),
);

const fallbackNetworks = defaultNetworks();
const networks = computed<CheckoutNetwork[]>(() =>
	props.networks?.length ? props.networks : fallbackNetworks,
);
const networkId = useControllable(
	() => props.network,
	props.defaultNetwork,
	(next) => {
		emit("update:network", next);
		emit("network-change", next);
	},
);
const selectedNetwork = computed(
	() =>
		networks.value.find((option) => option.id === networkId.value) ??
		networks.value[0]!,
);
const phone = useControllable(
	() => props.phoneNumber,
	props.defaultPhoneNumber,
	(next) => {
		emit("update:phoneNumber", next);
		emit("phone-number-change", next);
	},
);

const amountError = ref<string | null>(null);
const phoneError = ref<string | null>(null);
// What the receipt reports, taken at submit so later edits can't change it.
const submitted = shallowRef<{
	request: PrepaidCreditsTopUpRequest;
	networkLabel: string;
} | null>(null);

const processing = computed(() => props.status === "processing");
const succeeded = computed(() => props.status === "succeeded");
const failed = computed(() => props.status === "failed");
const locked = computed(() => processing.value || succeeded.value);
const phase = computed(() =>
	succeeded.value ? "paid" : processing.value ? "pending" : "idle",
);

const receipt = ref(succeeded.value);
let receiptTimer: ReturnType<typeof setTimeout> | undefined;
function updateReceipt() {
	clearTimeout(receiptTimer);
	if (!succeeded.value) {
		receipt.value = false;
		return;
	}
	receiptTimer = setTimeout(() => {
		receipt.value = true;
	}, PREPAID_RECEIPT_DELAY_MS);
}
watch(succeeded, updateReceipt);
onMounted(updateReceipt);
onBeforeUnmount(() => clearTimeout(receiptTimer));

const submitRef = ref<HTMLButtonElement | null>(null);
const successRef = ref<HTMLDivElement | null>(null);
const successTitleRef = ref<HTMLHeadingElement | null>(null);
let submitFocused = false;
let focusInReceipt = false;
// The form goes inert as the receipt shows, and back again on Done; keyboard focus follows the visible view.
watch(
	receipt,
	(shown) => {
		if (shown && submitFocused) {
			submitFocused = false;
			successTitleRef.value?.focus();
		}
		if (!shown && focusInReceipt) {
			focusInReceipt = false;
			submitRef.value?.focus();
		}
	},
	{ flush: "post" },
);

const threshold = computed(() =>
	prepaidLowBalanceThreshold(props.lowBalanceThreshold, props.baseline),
);
const tone = computed(() => prepaidBalanceTone(props.balance, threshold.value));
const meterBaseline = computed(() =>
	props.baseline !== undefined && props.baseline > 0 ? props.baseline : null,
);
const ratio = computed(() =>
	meterBaseline.value === null
		? 0
		: Math.min(Math.max(props.balance / meterBaseline.value, 0), 1),
);
const baselineText = computed(() =>
	meterBaseline.value === null
		? null
		: fill(labels.value.baseline, {
				baseline: formatMoney(meterBaseline.value),
			}),
);
const daysText = computed(() =>
	prepaidDaysLeftText(
		prepaidDaysLeft(props.balance, props.dailyUsage),
		labels.value,
		props.locales,
	),
);

const approveText = computed(() =>
	prepaidApproveText(
		labels.value,
		formatMoney(submitted.value?.request.amount ?? amount.value ?? 0),
		phone.value,
	),
);
const failureText = computed(() => props.error ?? labels.value.failed);

function submit(request: PrepaidCreditsTopUpRequest, networkLabel: string) {
	submitted.value = { request, networkLabel };
	emit("top-up", request);
}

function handleSubmit(event: Event) {
	event.preventDefault();
	if (locked.value) return;
	const nextAmountError = validatePrepaidAmount(
		amount.value,
		{
			choice: choice.value,
			customValue: customValue.value,
			minAmount: props.minAmount,
			maxAmount: props.maxAmount,
		},
		labels.value,
		formatMoney,
	);
	const nextPhoneError = validateMobileMoneyPhone(
		phone.value,
		selectedNetwork.value.id,
		labels.value.phoneRequired,
		labels.value.phoneInvalid,
		labels.value.phoneKenyan,
	);
	amountError.value = nextAmountError;
	phoneError.value = nextPhoneError;
	if (nextAmountError || nextPhoneError || amount.value === null) {
		if (nextAmountError && choice.value === PREPAID_CUSTOM_AMOUNT)
			document.getElementById(customId)?.focus();
		else if (nextPhoneError) document.getElementById(phoneId)?.focus();
		return;
	}
	submit(
		{
			amount: amount.value,
			network: selectedNetwork.value.id,
			phoneNumber: mobileMoneyPhoneNumber(
				phone.value,
				selectedNetwork.value.id,
			),
		},
		selectedNetwork.value.label,
	);
}

function retry() {
	if (props.onRetry) {
		props.onRetry();
		return;
	}
	if (submitted.value)
		submit(submitted.value.request, submitted.value.networkLabel);
}

function choosePreset(value: number) {
	choice.value = String(value);
	customValue.value = "";
	amountError.value = null;
	emit("amount-change", value);
}

function changeCustom(value: string) {
	choice.value = PREPAID_CUSTOM_AMOUNT;
	customValue.value = value;
	amountError.value = null;
	emit("amount-change", parsePrepaidAmount(value));
}

function changePhone(event: Event) {
	if (!(event.target instanceof HTMLInputElement)) return;
	phone.value = event.target.value;
	if (phoneError.value) phoneError.value = null;
	void resyncInput(event.target, () => phone.value);
}

function networkById(value: AcceptableValue | AcceptableValue[] | undefined) {
	return networks.value.find((item) => item.id === value);
}

function onNetworkSelect(next: AcceptableValue) {
	if (next) networkId.value = String(next);
}

function onSubmitFocus() {
	submitFocused = true;
}

function onSubmitBlur(event: FocusEvent) {
	if (event.relatedTarget) submitFocused = false;
}

function onReceiptFocusIn() {
	focusInReceipt = true;
}

function onReceiptFocusOut(event: FocusEvent) {
	if (
		event.relatedTarget instanceof Node &&
		!successRef.value?.contains(event.relatedTarget)
	)
		focusInReceipt = false;
}
</script>

<template>
	<section
		class="senly-prepaid-credits"
		:data-tone="tone"
		:data-status="status"
		:aria-labelledby="titleId"
	>
		<div class="senly-prepaid-credits__layout">
			<div class="senly-prepaid-credits__balance">
				<h2 :id="titleId" class="senly-prepaid-credits__title">
					<RenderNode :node="labels.title" />
				</h2>
				<div class="senly-prepaid-credits__figure">
					<p :id="balanceLabelId" class="senly-prepaid-credits__balance-label">
						<RenderNode :node="labels.balance" />
					</p>
					<p class="senly-prepaid-credits__amount">
						<AnimatedNumber
							:value="balance"
							:format="format"
							:locales="locales"
						/>
					</p>
				</div>
				<div v-if="meterBaseline !== null" class="senly-prepaid-credits__gauge">
					<div
						role="meter"
						:aria-labelledby="balanceLabelId"
						aria-valuemin="0"
						:aria-valuemax="meterBaseline"
						:aria-valuenow="Math.min(Math.max(balance, 0), meterBaseline)"
						:aria-valuetext="`${formatMoney(balance)} ${baselineText}`"
						class="senly-prepaid-credits__track"
					>
						<div
							class="senly-prepaid-credits__indicator"
							:style="{ width: `${ratio * 100}%` }"
						/>
					</div>
					<p class="senly-prepaid-credits__baseline">{{ baselineText }}</p>
				</div>
				<p v-if="daysText !== null" class="senly-prepaid-credits__days">
					{{ daysText }}
				</p>
				<p v-if="tone !== 'default'" class="senly-prepaid-credits__note">
					<AlertIcon />
					<span>
						<RenderNode
							:node="tone === 'critical' ? labels.noBalance : labels.lowBalance"
						/>
					</span>
				</p>
			</div>

			<div class="senly-prepaid-credits__topup">
				<form
					class="senly-prepaid-credits__form"
					:aria-labelledby="formTitleId"
					novalidate
					:data-hidden="receipt ? '' : undefined"
					:inert="receipt"
					@submit="handleSubmit"
				>
					<h3 :id="formTitleId" class="senly-prepaid-credits__heading">
						<RenderNode :node="labels.topUpTitle" />
					</h3>

					<fieldset class="senly-prepaid-credits__amounts">
						<legend class="senly-prepaid-credits__label">
							<RenderNode :node="labels.amount" />
						</legend>
						<div
							v-if="presets.length > 0"
							class="senly-prepaid-credits__presets"
						>
							<label
								v-for="value in presets"
								:key="value"
								class="senly-prepaid-credits__preset"
							>
								<input
									type="radio"
									class="senly-prepaid-credits__preset-radio"
									:name="`${id}-amount`"
									:value="value"
									:checked="choice === String(value)"
									:disabled="locked"
									@change="choosePreset(value)"
								/>
								<span class="senly-prepaid-credits__preset-text">{{
									formatMoney(value)
								}}</span>
							</label>
						</div>
						<div class="senly-prepaid-credits__field">
							<label :for="customId" class="senly-prepaid-credits__label">
								<RenderNode :node="labels.customAmount" />
							</label>
							<div
								class="senly-prepaid-credits__input-wrap"
								:data-active="choice === PREPAID_CUSTOM_AMOUNT ? '' : undefined"
							>
								<span
									v-if="moneyFormat.currency"
									class="senly-prepaid-credits__affix"
									aria-hidden="true"
									>{{ moneyFormat.currency }}</span
								>
								<input
									:id="customId"
									type="text"
									inputmode="decimal"
									autocomplete="off"
									class="senly-prepaid-credits__input"
									:placeholder="labels.customAmountPlaceholder"
									:value="customValue"
									:disabled="locked"
									:aria-invalid="amountError ? true : undefined"
									:aria-describedby="amountError ? customErrorId : undefined"
									@input="
										changeCustom(($event.target as HTMLInputElement).value)
									"
								/>
							</div>
							<p
								v-if="amountError"
								:id="customErrorId"
								class="senly-prepaid-credits__field-error"
							>
								{{ amountError }}
							</p>
						</div>
					</fieldset>

					<div class="senly-prepaid-credits__field">
						<label
							:id="networkLabelId"
							:for="networkTriggerId"
							class="senly-prepaid-credits__label"
						>
							<RenderNode :node="labels.network" />
						</label>
						<SelectRoot
							:model-value="selectedNetwork.id"
							:disabled="locked"
							@update:model-value="onNetworkSelect"
						>
							<SelectTrigger
								:id="networkTriggerId"
								:aria-labelledby="networkLabelId"
								class="senly-prepaid-credits__select"
							>
								<SelectValue
									v-slot="{ modelValue }"
									class="senly-prepaid-credits__select-value"
								>
									<NetworkOption
										v-if="networkById(modelValue)"
										:network="networkById(modelValue)!"
										block="senly-prepaid-credits"
									/>
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								<SelectItem
									v-for="option in networks"
									:key="option.id"
									:value="option.id"
									class="senly-prepaid-credits__select-item"
								>
									<NetworkOption
										:network="option"
										block="senly-prepaid-credits"
									/>
								</SelectItem>
							</SelectContent>
						</SelectRoot>
					</div>

					<div class="senly-prepaid-credits__field">
						<label :for="phoneId" class="senly-prepaid-credits__label">
							<RenderNode :node="labels.phone" />
						</label>
						<input
							:id="phoneId"
							type="tel"
							inputmode="tel"
							autocomplete="tel"
							class="senly-prepaid-credits__input senly-prepaid-credits__input--boxed"
							:placeholder="labels.phonePlaceholder"
							:value="phone"
							:disabled="locked"
							:aria-invalid="phoneError ? true : undefined"
							:aria-describedby="phoneError ? phoneErrorId : undefined"
							@input="changePhone"
						/>
						<p
							v-if="phoneError"
							:id="phoneErrorId"
							class="senly-prepaid-credits__field-error"
						>
							{{ phoneError }}
						</p>
					</div>

					<div class="senly-prepaid-credits__actions">
						<button
							ref="submitRef"
							type="submit"
							class="senly-prepaid-credits__submit"
							:data-phase="phase"
							:aria-disabled="locked ? true : undefined"
							:aria-describedby="statusId"
							@focus="onSubmitFocus"
							@blur="onSubmitBlur"
						>
							<span
								class="senly-prepaid-credits__submit-label"
								data-label="idle"
								:aria-hidden="phase !== 'idle'"
								><RenderNode :node="labels.submit" /><template
									v-if="amount !== null && amount > 0"
									>{{ " "
									}}<AnimatedNumber
										:value="amount"
										:format="format"
										:locales="locales" /></template
							></span>
							<span
								class="senly-prepaid-credits__submit-label"
								data-label="pending"
								:aria-hidden="phase !== 'pending'"
							>
								<RenderNode :node="labels.processing" />
							</span>
							<span
								class="senly-prepaid-credits__sr-only"
								:aria-hidden="phase !== 'paid'"
							>
								{{ labels.succeeded }}
							</span>
							<span
								class="senly-prepaid-credits__submit-icon"
								aria-hidden="true"
							>
								<span class="senly-prepaid-credits__submit-icon-scale">
									<SubmitIcon />
								</span>
							</span>
						</button>
						<p
							:id="statusId"
							class="senly-prepaid-credits__sr-only"
							role="status"
							aria-live="polite"
						>
							{{ processing ? approveText : succeeded ? labels.succeeded : "" }}
						</p>
						<p class="senly-prepaid-credits__sr-only" role="alert">
							<RenderNode :node="failed ? failureText : null" />
						</p>
						<p v-if="failed" class="senly-prepaid-credits__failed">
							<span aria-hidden="true"><RenderNode :node="failureText" /></span>
							<button
								v-if="onRetry || submitted"
								type="button"
								class="senly-prepaid-credits__retry"
								@click="retry"
							>
								<RenderNode :node="labels.retry" />
							</button>
						</p>
						<!-- The hint and the approval line share one cell, so the form keeps its height while processing. -->
						<div
							class="senly-prepaid-credits__message"
							:data-state="processing ? 'approve' : 'hint'"
						>
							<p class="senly-prepaid-credits__approve" aria-hidden="true">
								{{ approveText }}
							</p>
							<p
								class="senly-prepaid-credits__hint"
								:aria-hidden="processing ? true : undefined"
							>
								<RenderNode :node="labels.hint" />
							</p>
						</div>
					</div>
				</form>

				<div
					v-if="receipt"
					ref="successRef"
					class="senly-prepaid-credits__success"
					@focusin="onReceiptFocusIn"
					@focusout="onReceiptFocusOut"
				>
					<span class="senly-prepaid-credits__badge" aria-hidden="true">
						<CheckIcon />
					</span>
					<h3
						ref="successTitleRef"
						class="senly-prepaid-credits__success-title"
						tabindex="-1"
					>
						<RenderNode :node="labels.successTitle" />
					</h3>
					<dl class="senly-prepaid-credits__details">
						<div v-if="submitted" class="senly-prepaid-credits__detail">
							<dt><RenderNode :node="labels.amountAdded" /></dt>
							<dd>{{ formatMoney(submitted.request.amount) }}</dd>
						</div>
						<div class="senly-prepaid-credits__detail">
							<dt><RenderNode :node="labels.newBalance" /></dt>
							<dd>
								<AnimatedNumber
									:value="balance"
									:format="format"
									:locales="locales"
								/>
							</dd>
						</div>
						<div v-if="submitted" class="senly-prepaid-credits__detail">
							<dt><RenderNode :node="labels.paidWith" /></dt>
							<dd>{{ submitted.networkLabel }}</dd>
						</div>
						<div v-if="reference" class="senly-prepaid-credits__detail">
							<dt><RenderNode :node="labels.reference" /></dt>
							<dd class="senly-prepaid-credits__mono" translate="no">
								{{ reference }}
							</dd>
						</div>
					</dl>
					<button
						type="button"
						class="senly-prepaid-credits__done"
						@click="emit('done')"
					>
						<RenderNode :node="labels.done" />
					</button>
				</div>
			</div>
		</div>

		<div v-if="history" class="senly-prepaid-credits__history">
			<h3 :id="historyTitleId" class="senly-prepaid-credits__heading">
				<RenderNode :node="labels.history" />
			</h3>
			<p v-if="history.length === 0" class="senly-prepaid-credits__empty">
				<RenderNode :node="labels.historyEmpty" />
			</p>
			<div v-else class="senly-prepaid-credits__scroll">
				<table
					class="senly-prepaid-credits__table"
					:aria-labelledby="historyTitleId"
				>
					<thead>
						<tr>
							<th scope="col"><RenderNode :node="labels.historyDate" /></th>
							<th scope="col"><RenderNode :node="labels.historyNetwork" /></th>
							<th scope="col" data-align="end">
								<RenderNode :node="labels.historyAmount" />
							</th>
							<th scope="col" data-align="end">
								<RenderNode :node="labels.historyStatus" />
							</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="entry in history" :key="entry.id">
							<td class="senly-prepaid-credits__date">
								<RenderNode :node="entry.date" />
							</td>
							<td>
								<NetworkOption
									v-if="networkById(entry.network)"
									:network="networkById(entry.network)!"
									block="senly-prepaid-credits"
								/>
								<template v-else>{{ entry.network }}</template>
							</td>
							<td data-align="end" class="senly-prepaid-credits__money">
								{{ formatMoney(entry.amount) }}
							</td>
							<td data-align="end">
								<span
									class="senly-prepaid-credits__status"
									:data-status="entry.status"
									>{{ labels.topUpStatus[entry.status] }}</span
								>
							</td>
						</tr>
					</tbody>
				</table>
			</div>
		</div>
	</section>
</template>
