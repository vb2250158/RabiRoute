export const devicePreviewInterval = 60_000;
const gap = 1_250;
const captureTimeout = 9_000;

type PreviewJob = {
  visible: boolean;
  due: number;
  pending?: AbortController;
  run: (signal: AbortSignal) => Promise<void>;
  visibility: (visible: boolean) => void;
};

/** One queue for the device list, shared by all its cards. */
export function createDeviceCardPreviewQueue() {
  const jobs = new Map<Element, PreviewJob>();
  let observer: IntersectionObserver | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  let running = 0;
  let nextStart = 0;

  function schedule() {
    clearTimeout(timer);
    if (!active || running >= 2) return;
    let next: PreviewJob | undefined;
    for (const job of jobs.values()) {
      if (job.visible && !job.pending && (!next || job.due < next.due)) next = job;
    }
    if (!next) return;
    const job = next;
    timer = setTimeout(() => {
      const now = Date.now();
      const request = new AbortController();
      job.pending = request;
      job.due = now + devicePreviewInterval;
      nextStart = now + gap;
      running++;
      void job.run(AbortSignal.any([request.signal, AbortSignal.timeout(captureTimeout)]))
        .catch(() => {})
        .finally(() => {
          job.pending = undefined;
          running--;
          schedule();
        });
      schedule();
    }, Math.max(0, nextStart - Date.now(), job.due - Date.now()));
  }

  return {
    observe(element: Element, due: number, run: PreviewJob["run"], visibility: (visible: boolean) => void) {
      const job: PreviewJob = { visible: false, due, run, visibility };
      observer ??= new IntersectionObserver(entries => {
        for (const entry of entries) {
          const current = jobs.get(entry.target);
          if (!current) continue;
          current.visible = entry.isIntersecting;
          current.visibility(active && current.visible);
          if (!current.visible) current.pending?.abort();
        }
        schedule();
      });
      jobs.set(element, job);
      observer.observe(element);
      return {
        deferUntil(at: number) {
          job.due = Math.max(job.due, at);
          schedule();
        },
        dispose() {
          job.pending?.abort();
          observer?.unobserve(element);
          jobs.delete(element);
          if (!jobs.size) {
            observer?.disconnect();
            observer = undefined;
          }
          schedule();
        }
      };
    },
    setActive(value: boolean) {
      if (active === value) return;
      active = value;
      for (const job of jobs.values()) {
        job.visibility(active && job.visible);
        if (!active) job.pending?.abort();
      }
      schedule();
    }
  };
}

export type DeviceCardPreviewQueue = ReturnType<typeof createDeviceCardPreviewQueue>;
