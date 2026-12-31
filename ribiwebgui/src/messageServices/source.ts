import { inject, provide, type InjectionKey } from "vue";

type MessageReadSource = Readonly<{ deviceId: string; fetch: typeof fetch }>;
const sourceKey: InjectionKey<MessageReadSource> = Symbol("message-read-source");
const local: MessageReadSource = { deviceId: "", fetch: (...args) => fetch(...args) };

/** Role pages supply their scoped client. Account pages are always local to the selected Manager. */
export function provideMessageReadSource(source: MessageReadSource = local) {
  provide(sourceKey, source);
  return source;
}

export function useMessageReadSource() {
  return inject(sourceKey, local);
}
