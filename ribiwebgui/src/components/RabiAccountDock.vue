<script setup lang="ts">
import RabiAccountDockContent from "./RabiAccountDockContent.vue";
import { managerEventSource } from "../managerApi";
import { useGatewayStore } from "../stores/gatewayStore";
import { getTimeoutMs } from "../timeoutSettingsClient";

const store = useGatewayStore();
</script>

<template>
  <RabiAccountDockContent endpoint="/api/rabilink/host-account"
    :relay="store.meta.rabiLinkRelay" :generation="store.meta.applicationGenerationId" :manager-instance-id="store.meta.managerInstanceId"
    :events="() => managerEventSource('/api/events')"
    :timeout="() => getTimeoutMs('webgui.rabilink.account.submit', 30000)"
    @relay-changed="store.meta.rabiLinkRelay = $event" />
</template>
