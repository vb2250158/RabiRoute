<script setup lang="ts">
import RrToastItem from "./RrToastItem.vue";
import { dismissToast, toasts } from "./toast";
</script>

<template>
  <div class="rr-toasts" aria-live="polite">
    <TransitionGroup name="rr-toast">
      <RrToastItem v-for="toast in toasts" :key="toast.id" :toast="toast" @dismiss="dismissToast" />
    </TransitionGroup>
  </div>
</template>
