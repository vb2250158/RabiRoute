<script setup lang="ts">
import { computed } from "vue";
import { configFields, configValue, changeConfig, type ConfigField } from "./workbenchEditor";
import AutoDlFields from './AutoDlFields.vue';
import { workflowDefaults } from './workflowParameters';
import { type CloudOption, autodlCommand } from './autodlVideo';
const props=defineProps<{kind:string;modelValue:Record<string,any>;fields?:ConfigField[];exclude?:string[];
  generationModels?: {id:string;label:string;provider?:string;workflow?:CloudOption["workflow"]}[]}>();
const emit=defineEmits<{"update:modelValue":[value:Record<string,any>]}>();
const cloudOption=computed(()=>props.generationModels?.find(o=>o.id===props.modelValue.command?.model && o.workflow) as CloudOption|undefined);
const fields = computed(() => (props.fields ?? configFields[props.kind] ?? []).filter(field => {
  // Fields already rendered by the type-specific main area are not repeated here.
  if (props.exclude?.includes(field.path)) return false;
  if (props.kind === 'generate' && props.modelValue.command?.model?.startsWith('api:')) return field.path==='command.model';
  if (props.kind === "generate" && String(props.modelValue.command?.model || "").startsWith("cli:") &&
      ["command.frames", "command.seed", "deviceId"].includes(field.path)) return false;
  // The Agent picker owns the target once a CLI or an exact session is bound; a session still needs its source task.
  if (props.modelValue.cli) return !/^(agentBindingKey|target\.|source\.)/.test(field.path);
  if (props.modelValue.target?.threadId) return !/^(agentBindingKey|target\.)/.test(field.path);
  // 独立核验的单节点声明与多节点声明互斥（workbenchGraph 校验会直接拒），界面上只给一种。
  if (field.path === "independentFromNodeIds") return props.modelValue.independentFromNodeId === undefined;
  if (field.path === "independentFromNodeId") return !Array.isArray(props.modelValue.independentFromNodeIds);
  return true;
}));
const parameters = computed(() => (Array.isArray(props.modelValue.parameterSchema) ? props.modelValue.parameterSchema : [])
  .filter(param => !props.modelValue.cli || param.name !== "model"));
function display(field:ConfigField){const value=configValue(props.modelValue,field.path);return field.type==='lines'?(Array.isArray(value)?value.join('\n'):value==null?'':String(value)):value??'';}
function parameter(param:Record<string,any>){return Object.hasOwn(props.modelValue.parameterValues||{},param.name)?props.modelValue.parameterValues[param.name]:param.default;}
function updateParameter(param:Record<string,any>,value:string|boolean){if(param.kind==='check'&&!props.modelValue.checkParameterSink)return;const values={...(props.modelValue.parameterValues||{})};if(value==='')delete values[param.name];else values[param.name]=param.type==='number'?Number(value):value;emit('update:modelValue',{...props.modelValue,parameterValues:values});}
function resetParameter(name:string){const values={...(props.modelValue.parameterValues||{})};delete values[name];emit('update:modelValue',{...props.modelValue,parameterValues:values});}
function selectGenerationModel(field: ConfigField, model: string | null) {
  const config = changeConfig(props.modelValue, field, model || "");
  if (model?.startsWith('api:')) {
    const option=props.generationModels?.find(o=>o.id===model && o.workflow) as CloudOption|undefined;
    if(!option)return;
    config.command = autodlCommand(option,workflowDefaults(option.workflow.input_rules),false);
    delete config.deviceId;
  } else if (props.modelValue.command?.model?.startsWith('api:')) {
    delete config.command.parameters; delete config.command.workflowId; delete config.command.duration;
    delete config.command.resolution;
  }
  if (model?.startsWith("cli:")) {
    const { model: selected, prompt, width, height } = config.command;
    config.command = { model: selected, prompt, width, height };
    delete config.deviceId;
  }
  emit("update:modelValue", config);
}
</script>
<template>
  <div class="node-fields">
    <label v-for="field in fields" :key="field.path">
      <template v-if="field.type==='boolean'"><input type="checkbox" :checked="configValue(modelValue,field.path)===true" @change="emit('update:modelValue',changeConfig(props.modelValue,field,($event.target as HTMLInputElement).checked))"/>{{field.label}}</template>
      <template v-else>{{field.label}}
        <v-combobox v-if="field.path === 'command.model' && generationModels?.length" :model-value="display(field)"
          :items="generationModels.map(model => ({ title: model.provider && model.provider !== model.label ? model.label + ' · ' + model.provider : model.label, value: model.id }))"
          :return-object="false" aria-label="选择生成模型" density="compact" hide-details @update:model-value="model => selectGenerationModel(field, model)" />
        <select v-else-if="field.type==='select'" :value="configValue(modelValue,field.path)||''" @change="emit('update:modelValue',changeConfig(props.modelValue,field,($event.target as HTMLSelectElement).value))"><option value="">选择位置或类型</option><option v-for="option in field.options" :key="option" :value="option">{{option}}</option></select>
        <textarea v-else-if="field.type==='lines'||field.type==='textarea'" :value="display(field)" rows="3" @input="emit('update:modelValue',changeConfig(props.modelValue,field,($event.target as HTMLTextAreaElement).value))"/>
        <input v-else :type="field.type==='number'?'number':'text'" :value="configValue(modelValue,field.path)??''" @input="emit('update:modelValue',changeConfig(props.modelValue,field,($event.target as HTMLInputElement).value))"/>
      </template>
    </label>
    <AutoDlFields v-if="cloudOption" :rules="cloudOption.workflow.input_rules" :model-value="modelValue.command.parameters || {}" @update:model-value="v => cloudOption && emit('update:modelValue',{...modelValue, command:autodlCommand(cloudOption,v,false)})" />
    <fieldset v-if="parameters.length"><legend>工作流参数</legend><small v-if="!modelValue.checkParameterSink && parameters.some(param => param.kind === 'check')">只读的检查阈值由工具配置管理。</small><label v-for="param in parameters" :key="param.name">{{param.label||param.name}}<input v-if="param.type==='flag'" type="checkbox" :checked="parameter(param)===true" :disabled="param.kind==='check'&&!modelValue.checkParameterSink" @change="updateParameter(param,($event.target as HTMLInputElement).checked)"/><select v-else-if="Array.isArray(param.options)" :value="parameter(param)" :disabled="param.kind==='check'&&!modelValue.checkParameterSink" @change="updateParameter(param,($event.target as HTMLSelectElement).value)"><option v-for="option in param.options" :key="String(option)" :value="option">{{option}}</option></select><input v-else :type="param.type==='number'?'number':'text'" :min="param.min" :max="param.max" :value="parameter(param)??''" :disabled="param.kind==='check'&&!modelValue.checkParameterSink" @input="updateParameter(param,($event.target as HTMLInputElement).value)"/><button v-if="Object.hasOwn(modelValue.parameterValues||{},param.name)" class="reset-param" @click="resetParameter(param.name)">恢复默认</button></label></fieldset>
  </div>
</template>
<style scoped>.node-fields label{display:block;margin:14px 0;color:var(--wb-muted,#b5c4d1);font-size:12px}.node-fields input,.node-fields textarea,.node-fields select{display:block;width:100%;padding:9px 10px;margin-top:6px;background:var(--wb-input,#192630);border:1px solid var(--wb-border,#405363);border-radius:6px;color:var(--wb-text,#edf3f7);font:inherit;font-size:14px}.node-fields input[type=checkbox]{display:inline-block;width:auto;margin-right:8px}.node-fields textarea{resize:vertical}.node-fields fieldset{border:0;border-top:1px solid var(--wb-border);padding:12px 0}.node-fields legend{font-size:12px;padding-right:10px}.node-fields small{display:block;color:#d6bd87;margin-top:5px}.node-fields :disabled{opacity:.55}.reset-param{font-size:11px;color:var(--wb-accent);margin-top:5px}</style>
