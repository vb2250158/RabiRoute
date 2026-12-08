/// <reference types="vite/client" />

declare module "*?rabi-sha256" {
  const digest: string;
  export default digest;
}

declare module "*.vue" {
  import type { DefineComponent } from "vue";
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}
