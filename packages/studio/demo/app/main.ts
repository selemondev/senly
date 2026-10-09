// Import order is load order: the shim pairs the page and installs the fetch shim before the UI evaluates.
import "../src/page/shim";
import "../../ui/src/main.tsx";
