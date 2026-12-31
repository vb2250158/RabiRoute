import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { computed, reactive, ref } from 'vue';
import ts from 'typescript';

test('shell status distinguishes unreadable catalog from a healthy service and a functioning module', () => {
  const f = readFileSync(new URL('../src/App.vue', import.meta.url),'utf8');
  const start=f.indexOf('const connectionLabel = computed('),end=f.indexOf('const activePageSaveAction',start);
  assert.ok(start>0&&end>start);
  const values = { computed, managerConnected: ref(true), pluginCatalogStore: { status: ref('ready'),lastRefreshError: ref('') },
    route: reactive({ name: 'device-link' }), PLUGIN_RECOVERY_ROUTE_NAME: 'plugin-recovery',
    webPluginPageLoading: (status: string) => status === 'loading',
    catalogRecovery: { denied: ref(false),recovering: ref(false) } };
  const code=ts.transpileModule(f.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const result=vm.runInNewContext(code+'\nconnectionLabel',values);
  assert.equal(result.value,'已连接');
  values.route.name = 'plugin-recovery';
  assert.equal(result.value, '页面不可用');
  values.pluginCatalogStore.status.value = 'loading';
  assert.equal(result.value, '正在加载');
  values.pluginCatalogStore.status.value = 'ready';
  values.pluginCatalogStore.lastRefreshError.value='unreachable';
  assert.equal(result.value,'目录不可用');
  values.catalogRecovery.recovering.value=true;
  assert.equal(result.value,'正在重连');
  values.managerConnected.value=false;
  assert.equal(result.value,'离线');
});
