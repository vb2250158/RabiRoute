import { getTimeoutMs } from "./timeoutSettingsClient";
import {
  defineAsyncComponent,
  defineComponent,
  h,
  mergeProps,
  onActivated,
  onDeactivated,
  type AsyncComponentLoader,
  type Component,
  type VNode
} from "vue";

export const ROUTE_LOAD_TIMEOUT_MS = 12_000;

export type ImmediateRouteComponentOptions = {
  errorComponent?: Component;
  onLoadError?: (error: unknown) => void;
  onLoadSuccess?: () => void;
  onPageMounted?: () => void;
  timeoutMs?: number;
};

export function createImmediateRouteComponent(
  loader: AsyncComponentLoader,
  loadingComponent: Component,
  options: ImmediateRouteComponentOptions = {}
): Component {
  const asyncPage = defineAsyncComponent({
    loader: async () => {
      try {
        const component = await loader();
        options.onLoadSuccess?.();
        return component;
      } catch (error) {
        options.onLoadError?.(error);
        throw error;
      }
    },
    loadingComponent,
    errorComponent: options.errorComponent,
    delay: 0,
    timeout: options.timeoutMs ?? getTimeoutMs("webgui.route.load", 12000),
    suspensible: false
  });

  return defineComponent({
    name: "ImmediateRoutePage",
    inheritAttrs: false,
    setup(_props, { attrs, slots }) {
      let mounted = false;
      let active = true;
      // Vue forwards the same vnode hooks to the loading placeholder.
      function onVnodeMounted(vnode: VNode) {
        if (vnode.type === loadingComponent) return;
        mounted = true;
        if (active) options.onPageMounted?.();
      }
      onDeactivated(() => { active = false; });
      onActivated(() => {
        if (!active && mounted) options.onPageMounted?.();
        active = true;
      });
      return () => h(asyncPage, mergeProps(attrs, { onVnodeMounted }), slots);
    }
  });
}
