// Import order is load order: the shim pairs the page and installs the fetch shim before the reference evaluates.
import "../src/page/shim";
import "../src/page/reference-theme";
import "../../reference/src/main.tsx";
