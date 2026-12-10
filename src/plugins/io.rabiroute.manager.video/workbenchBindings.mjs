import path from 'node:path';
import {COMMAND_INPUT_PARAMETER, expandVariables} from './workbenchGraph.mjs';
import {fingerprint, ownedFile} from './workbenchArtifacts.mjs';

/** Trusted per-machine roots may vary by a validated date, never by an arbitrary path variable. */
export function resolveWorkbenchBinding(binding, variables) {
  const copy=structuredClone(binding), dates=variables.filter(row=>row.type==='date');
  for(const [key,value] of Object.entries(copy.roots||{})) {
    if(typeof value!=='string')throw new Error('目录绑定必须是字符串。');
    const result=expandVariables(value,dates);
    if(!path.isAbsolute(result))throw new Error('目录绑定必须是绝对路径。');
    copy.roots[key]=result;
  }
  return copy;
}
export function expandRootReferences(value, roots) {
  if(typeof value!=='string')return value;
  return value.replace(/\{root:([A-Za-z_][A-Za-z0-9_]*)\}/g,(_,key)=>{
    if(!roots[key])throw new Error('未配置目录绑定：'+key);
    return roots[key];
  });
}

/** A linked file is passed as a single argv element, using live-verified evidence for this attempt. */
export async function resolveCommandInputArgs(args, node, run, attempt, locateArtifact) {
  const roots = run.binding.roots;
  const resolved = new Map();
  const result = [];
  for (const arg of args) {
    if (!arg.includes('{input:')) {
      result.push(expandRootReferences(arg, roots));
      continue;
    }
    const name = /^\{input:([^{}]+)\}$/.exec(arg)?.[1];
    if (!name || !COMMAND_INPUT_PARAMETER.test(name)) {
      throw new Error('输入路径占位符须独立占一项，例如 {input:report}。');
    }
    if (resolved.has(name)) {
      result.push(resolved.get(name));
      continue;
    }
    const input = (node.inputs ?? []).find(row => row.parameter === name);
    if (!input) throw new Error(`命令路径参数未连接：${name}。`);

    const evidence = attempt.inputEvidence ?? [];
    let verified, ref;
    if (input.producerNodeId) {
      const parent = run.attempts[input.producerNodeId] ?? run.scopedInputs?.[node.id]?.artifacts?.[input.producerNodeId];
      const items = Object.hasOwn(attempt.instanceInputs ?? {}, input.producerNodeId) && attempt.instanceInputs[input.producerNodeId];
      const ids = items ? new Set(items.flatMap(item => item.artifacts?.map(file => file.artifactId) ?? [])) : undefined;
      const artifacts = ids ? evidence.filter(row => ids.has(row.artifactId)) : parent?.artifacts ?? [];
      const files = artifacts.filter(row => row.key === input.artifactKey);
      if (!items && (parent?.state !== 'succeeded' || parent.validation?.some(row => row.key === input.artifactKey && row.passed === false))) {
        throw new Error(`命令路径参数的产物尚未通过校验：${name}。`);
      }
      if (files.length !== 1) throw new Error(`命令路径参数须对应一份文件：${name}。`);
      const file = files[0];
      ref = file;
      verified = evidence.find(row => row.artifactId === file.artifactId && row.key === file.key &&
        row.root === file.root && row.path === file.path && row.sha256 === file.sha256 && row.bytes === file.bytes);
    } else {
      ref = input.ref;
      verified = evidence.find(row => row.ref?.root === ref?.root && row.ref?.path === ref?.path);
    }
    const location = input.producerNodeId && locateArtifact && ref
      ? locateArtifact(ref) : { root: roots[ref?.root], path: ref?.path };
    const root = location.root;
    if (!verified || typeof root !== 'string' || !path.isAbsolute(root)) {
      throw new Error(`命令路径参数缺少本机文件校验：${name}。`);
    }
    const file = await ownedFile(root, location.path);
    const actual = await fingerprint(path.dirname(file), path.basename(file));
    if (actual.sha256 !== verified.sha256 || actual.bytes !== verified.bytes) {
      throw new Error(`命令路径参数的文件已发生变化：${name}。`);
    }
    resolved.set(name, file);
    result.push(file);
  }
  return result;
}
/** Parameters are data; check parameters retain their configuration reference rather than becoming unknown CLI flags. */
export function resolveNodeParameters(node) {
  const result=structuredClone(node), values=result.config.parameterValues||{}, schema=result.config.parameterSchema||[];
  if(!Array.isArray(schema)||!values||typeof values!=='object'||Array.isArray(values))throw new Error('节点参数定义无效。');
  const names=new Set(), checks={},checkOverrides={};
  for(const param of schema) {
    if(!param.name||names.has(param.name))throw new Error('节点参数身份重复或缺失。');names.add(param.name);
    const value=Object.hasOwn(values,param.name)?values[param.name]:param.default;
    if(value===undefined||value===null||value==='')continue;
    if(param.type==='flag' ? typeof value!=='boolean' : param.type==='number' ? typeof value!=='number'||!Number.isFinite(value) : typeof value!=='string')throw new Error('节点参数类型无效：'+param.name);
    if(param.options&&!param.options.includes(value)||param.min!==undefined&&value<param.min||param.max!==undefined&&value>param.max)throw new Error('节点参数超出范围：'+param.name);
    if(param.kind==='check'){checks[param.name]=value;if(Object.hasOwn(values,param.name)&&value!==param.default){if(!result.config.checkParameterSink)throw new Error('该工具尚未绑定阈值配置写入口：'+param.name);checkOverrides[param.name]=value;}continue;}
    if(result.kind!=='command')continue;
    const flag=param.flag||'--'+param.name;
    if(!/^--?[A-Za-z0-9_-]+$/.test(flag))throw new Error('节点参数 flag 无效。');
    const argv=result.config.argv;
    if(!Array.isArray(argv))throw new Error('命令参数必须是数组。');
    const index=argv.indexOf(flag);
    // An unchanged default must preserve the source command's explicit flag.
    if(!Object.hasOwn(values,param.name)&&index>=0)continue;
    if(index>=0)argv.splice(index,param.type==='flag'?1:2);
    if(param.type==='flag'){if(value)argv.push(flag);}else argv.push(flag,String(value));
  }
  for(const key of Object.keys(values))if(!names.has(key))throw new Error('未知节点参数：'+key);
  if(Object.keys(checks).length)result.config.resolvedChecks=checks;
  if(Object.keys(checkOverrides).length)result.config.checkOverrides=checkOverrides;
  return result;
}
