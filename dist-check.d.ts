// The ui package's emitted declarations re-export component CSS via side-effect
// imports (`import "./components/x.css"`). Bundlers handle these at build time;
// teach the dist type-check that a .css import is a valid (opaque) module.
declare module "*.css";
