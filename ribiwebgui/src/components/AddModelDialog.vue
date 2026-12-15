<script setup lang="ts">
import { useI18n } from "../i18n/index";

const open = defineModel<boolean>({ required: true });
defineProps<{ showApi: boolean; canAddApi: boolean }>();
const emit = defineEmits<{ addApi: [] }>();
const { isEnglish } = useI18n();
</script>

<template>
  <v-dialog v-model="open" max-width="1080" scrollable :aria-label="isEnglish ? 'Add model' : '添加模型'">
    <v-card :title="isEnglish ? 'Add model' : '添加模型'">
      <v-card-text class="d-flex flex-column ga-4">
        <div v-if="showApi && canAddApi">
          <v-btn variant="tonal" color="primary" prepend-icon="mdi-api" :disabled="!canAddApi" @click="emit('addApi')">
            {{ isEnglish ? "Add API model" : "添加 API 模型" }}
          </v-btn>
        </div>
        <slot />
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="open = false">{{ isEnglish ? "Close" : "关闭" }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
