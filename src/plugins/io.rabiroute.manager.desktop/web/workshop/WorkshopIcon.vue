<script setup lang="ts">
defineProps<{ name: string }>();
const paths: Record<string, string> = {
  orbit: "M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM4 11c-6 6 0 8 9 4S26 5 18 7",
  waves: "M2 8c6 0 9-8 14-3s5 3 6 3M2 14c6 0 9-8 14-3s5 3 6 3M2 20c6 0 9-8 14-3s5 3 6 3",
  pulse: "M12 2q0 10 10 10-10 0-10 10 0-10-10-10 10 0 10-10ZM19 2v5m-2.5-2.5h5",
  still: "M7 3h10q4 0 4 4v10q0 4-4 4H7q-4 0-4-4V7q0-4 4-4ZM10 9v6m4-6v6",
  back: "M20 12H4m7 7-7-7 7-7",
  close: "M6 6l12 12M18 6 6 18",
  check: "m4.5 12.5 5 5 10-11",
  search: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Zm-2 5L21 21",
  refresh: "M20.5 10a8.6 8.6 0 1 0-1.8 7M20.5 4v6H15",
  plus: "M12 5v14M5 12h14",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  upload: "M12 15V3M7 8l5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  share: "M22 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm14 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 11l8-5m-8 7 8 5",
  image: "M3 5q0-2 2-2h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2ZM3 17l6-6 5 5 3-3 4 4M17 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Z",
  code: "m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18",
  edit: "M14 5 4 15l-1 6 6-1L20 9q2-2 0-4l-1-1q-2-2-5 1Zm0 1 5 5",
  link: "M10 7l2-2a5 5 0 0 1 7 7l-2 2m-7 3-2 2a5 5 0 1 1-7-7l3-3m3 5 8-8",
  trash: "M3 6h18m-12 0V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  copy: "M9 8h10q2 0 2 2v9q0 2-2 2H9q-2 0-2-2v-9q0-2 2-2Zm-6 9V5q0-2 2-2h11",
  eye: "M2 12q10-16 20 0-10 16-20 0Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  layers: "m2 8 10-5 10 5-10 5Zm0 4 10 5 10-5M2 16l10 5 10-5",
  external: "M14 4h6v6m0-6L10 14M10 5H5q-2 0-2 2v12q0 2 2 2h12q2 0 2-2v-5",
  palette: "M12 22a10 10 0 1 1 10-10c0 4-3 4-6 4-3 0 0 6-4 6ZM7 10a.6.6 0 1 1-.1 0M11 6.5a.6.6 0 1 1-.1 0M16 8a.6.6 0 1 1-.1 0M7 15a.6.6 0 1 1-.1 0"
};
</script>
<template>
  <svg class="tw-glyph" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path :d="paths[name]" />
  </svg>
</template>
