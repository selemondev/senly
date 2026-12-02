/// <reference path="../styles.d.ts" />
import "./calendar.css";
import "../components/button.css";
import "../components/calendar.css";
import "../components/date-range-picker.css";

export type { DateRange } from "./components/calendar";
export type {
	DateRangeField,
	DateRangePreset,
} from "./components/date-range-picker";
export { default as DateRangePicker } from "./components/DateRangePicker.vue";
export type { DateRangePickerProps } from "./components/DateRangePicker.vue";
