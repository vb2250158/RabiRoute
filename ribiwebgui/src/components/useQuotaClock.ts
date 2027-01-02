import { onBeforeUnmount, onMounted, ref } from "vue";

export function useQuotaClock() {
  const quotaClock = ref(Date.now());
  let clockTimer: ReturnType<typeof setTimeout> | undefined;

  function updateQuotaClock() {
    clearTimeout(clockTimer);
    if (document.hidden) return;
    quotaClock.value = Date.now();
    clockTimer = setTimeout(updateQuotaClock, 60_000);
  }
  onMounted(() => {
    updateQuotaClock();
    document.addEventListener("visibilitychange", updateQuotaClock);
  });
  onBeforeUnmount(() => {
    clearTimeout(clockTimer);
    document.removeEventListener("visibilitychange", updateQuotaClock);
  });
  return { quotaClock, updateQuotaClock };
}
