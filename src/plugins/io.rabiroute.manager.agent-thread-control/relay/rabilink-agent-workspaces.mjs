// The relay owns membership and grants. Only the original PC resolves a grant
// to a native thread. Neither a peer tunnel nor a portable PC credential is shared.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const secret = () => randomBytes(24).toString('base64url');
const key = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const label = (value, limit = 100) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const fail = (status, code) => { throw Object.assign(new Error(code), { status, code }); };
const denied = () => fail(403, 'WORKSPACE_ACCESS_DENIED');
const invalid = () => fail(400, 'WORKSPACE_INVALID_REQUEST');
const missing = () => fail(404, 'WORKSPACE_SOURCE_UNAVAILABLE');
const tooMany = () => fail(409, 'WORKSPACE_LIMIT_REACHED');
const accountLabel = user => label(user?.nickname || user?.username) || 'Rabi 用户';
const sourceKey = (ownerId, address, sourceId, threadKey) => hash([ownerId, address, sourceId, threadKey]).slice(0, 32);
const messageHash = text => hash(text.replaceAll('\r\n', '\n').trim());
function choice(value) {
  if (!key(value?.sourceId) || !key(value.key) || !['agent', 'project', 'thread'].includes(value.kind)) invalid();
  return { sourceId: value.sourceId, kind: value.kind, key: value.key };
}
const sameChoice = (a, b) => a.sourceId === b.sourceId && a.kind === b.kind && a.key === b.key;
const userId = (space, id) => hash([space.id, id]).slice(0, 32);

// The deployed relay also runs on Node 20. Keep one atomic membership catalog,
// separate from the app credentials, and shard receipt metadata by message ID.
// Single relay process: mutations are synchronous, with no await between guard and save.
function openStore(file) {
  const memory = file === ':memory:';
  const receipts = new Map();
  function load(name, fallback) {
    if (memory) return fallback;
    try { return JSON.parse(readFileSync(name, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return fallback;
      throw error; // Never replace unreadable authorization state with an empty catalog.
    }
  }
  function save(name, value) {
    if (memory) return;
    mkdirSync(dirname(name), { recursive: true, mode: 0o700 });
    const staging = name + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(staging, JSON.stringify(value), { encoding: 'utf8', flag: 'wx', flush: true, mode: 0o600 });
      renameSync(staging, name);
    } catch (error) {
      try { unlinkSync(staging); } catch { /* The previous live file is still authoritative. */ }
      throw error;
    }
  }
  const data = load(file, { version: 1, spaces: [] });
  if (data?.version !== 1 || !Array.isArray(data.spaces) || data.spaces.some(s => !s?.id || !s.creator ||
      !Array.isArray(s.members) || !s.members.includes(s.creator) || !Array.isArray(s.grants))) {
    throw new Error('Invalid shared workspace catalog.');
  }
  let spaces = new Map(data.spaces.map(s => [s.id, s]));
  function change(id, item) {
    const next = new Map(spaces);
    if (item) next.set(id, structuredClone(item)); else next.delete(id);
    save(file, { version: 1, spaces: [...next.values()] });
    spaces = next;
  }
  function pathFor(id) {
    if (!/^webchat-[a-f0-9]{32}$/.test(id)) invalid();
    return join(dirname(file), 'agent-workspace-receipts', id.slice(8, 10), id + '.json');
  }
  function remember(row) {
    if (!memory && receipts.size >= 4096) receipts.delete(receipts.keys().next().value);
    receipts.set(row.id, row);
    return row;
  }
  function receipt(id) {
    if (receipts.has(id)) return receipts.get(id);
    const saved = load(pathFor(id));
    if (saved === undefined) return;
    if (!saved || saved.id !== id || !saved.account || !saved.thread || !saved.digest || !saved.state) {
      throw new Error('Invalid workspace message receipt.');
    }
    return remember(saved);
  }
  function writeReceipt(row) {
    save(pathFor(row.id), row);
    remember(row);
  }
  return {
    space: id => structuredClone(spaces.get(id)),
    save: item => change(item.id, item),
    delete: id => change(id),
    invited: code => {
      const digest = hash(code);
      return structuredClone([...spaces.values()].find(s => s.invite === digest));
    },
    spaces: id => structuredClone([...spaces.values()].filter(s => s.members.includes(id))),
    receipt,
    reserve: (id, account, thread, digest) => writeReceipt({ id, account, thread, digest, state: 'uncertain', createdAt: Date.now() }),
    record: (id, state) => writeReceipt({ ...receipt(id), state }),
    close: () => receipts.clear()
  };
}

// principal() resolves the original token again, including account status. The
// lease also expires on credential rotation, membership change or device rebind.
export function createAgentWorkspaceService({ file, devices, dispatch, now = Date.now }) {
  let storage;
  const tickets = new Map();
  const inFlight = new Map();
  const db = () => storage ??= openStore(file);
  // Each signed-in viewer sees only an opaque change cursor. A reconnect
  // resumes from its last list, including events received while reading history.
  const channels = new Map();
  function channel(id) {
    let entry = channels.get(id);
    if (!entry) {
      if (channels.size >= 8192) {
        const inactive = [...channels].find(([, value]) => !value.listeners.size);
        if (!inactive) fail(429, 'WORKSPACE_BUSY');
        channels.delete(inactive[0]);
      }
      entry = { cursor: randomUUID(), listeners: new Set() };
      channels.set(id, entry);
    }
    return entry;
  }
  function notify(ids) {
    for (const id of new Set(ids)) {
      const entry = channels.get(id);
      if (!entry) continue;
      entry.cursor = randomUUID();
      for (const wake of entry.listeners) wake();
    }
  }
  function commit(item) {
    const previous = db().space(item.id);
    db().save(item);
    notify([...previous?.members ?? [], ...item.members]);
  }
  async function watch(principal, actor, cursor, signal) {
    if (typeof cursor !== 'string' || cursor.length !== 36) invalid();
    const entry = channel(actor.id);
    if (entry.listeners.size >= 32) fail(429, 'WORKSPACE_BUSY');
    if (entry.cursor === cursor && !signal?.aborted) {
      await new Promise(resolve => {
        const wake = () => {
          clearTimeout(deadline);
          signal?.removeEventListener('abort', wake);
          entry.listeners.delete(wake);
          resolve();
        };
        const deadline = setTimeout(wake, 15000).unref();
        entry.listeners.add(wake);
        signal?.addEventListener('abort', wake, { once: true });
      });
    }
    if (current(principal).id !== actor.id) denied();
    return { cursor: entry.cursor };
  }
  function activity(actor, grantIds) {
    if (!actor.credentialHash) denied();
    const device = devices(actor.id).find(pc => pc.credentialHash === actor.credentialHash);
    if (!device) denied();
    if (!Array.isArray(grantIds) || grantIds.length > 1000 || grantIds.some(id => typeof id !== 'string')) invalid();
    const changed = new Set(grantIds);
    const visible = db().spaces(actor.id).filter(space => space.grants.some(g =>
      g.address === device.address && g.owner === actor.id && changed.has(g.id)));
    notify(visible.flatMap(s => s.members));
    return {};
  }
  const member = (id, caller) => {
    if (typeof id !== 'string') invalid();
    const item = db().space(id);
    if (!item?.members.includes(caller)) denied();
    return item;
  };
  function current(principal) {
    const actor = principal();
    if (!actor?.id) fail(401, 'WORKSPACE_LOGIN_REQUIRED');
    return actor;
  }
  function target(owner, address) {
    const found = devices(owner).find(row => row.address === address);
    if (!found?.online) fail(503, 'WORKSPACE_DEVICE_OFFLINE');
    return found;
  }
  async function remote(principal, owner, address, command, validate) {
    if (tickets.size >= 512 || (inFlight.get(owner) || 0) >= 24) fail(429, 'WORKSPACE_BUSY');
    const actor = current(principal).id;
    const pc = target(owner, address);
    const ticket = secret();
    const timeout = command.action === 'send' ? 45000 : 18000;
    const deadline = now() + timeout;
    const guard = () => {
      if (current(principal).id !== actor || target(owner, address).credentialHash !== pc.credentialHash) denied();
      validate();
    };
    guard();
    const lease = { command, owner, credential: pc.credentialHash, guard, deadline, claimed: false };
    tickets.set(ticket, lease);
    inFlight.set(owner, (inFlight.get(owner) || 0) + 1);
    try {
      const result = await dispatch(pc, ticket, timeout);
      guard();
      if (!lease.claimed || !result) fail(503, 'WORKSPACE_OWNER_UNAVAILABLE');
      if (result.errorCode === 'WORKSPACE_SOURCE_UNAVAILABLE') missing();
      if (result.errorCode === 'WORKSPACE_READ_ONLY') fail(403, result.errorCode);
      if (result.errorCode === 'WORKSPACE_HISTORY_UNAVAILABLE') fail(409, result.errorCode);
      if (result.errorCode || now() > deadline) fail(503, 'WORKSPACE_OWNER_UNAVAILABLE');
      return result;
    } finally {
      tickets.delete(ticket);
      const left = inFlight.get(owner) - 1;
      if (left) inFlight.set(owner, left); else inFlight.delete(owner);
    }
  }

  function view(item, actor) {
    const admin = item.creator === actor.id;
    const person = id => ({ id: userId(item, id), name: accountLabel(actor.profile(id)), mine: id === actor.id, creator: item.creator === id });
    return { id: item.id, name: item.name, admin, hasInvite: admin && Boolean(item.invite),
      members: item.members.map(person),
      grants: item.grants.map(g => ({ id: g.id, kind: g.kind, name: g.name, device: g.device, provider: g.provider,
        label: g.label, owner: person(g.owner), canSend: g.canSend })) };
  }
  function list(actor) {
    return { cursor: channel(actor.id).cursor, me: accountLabel(actor.profile(actor.id)), spaces: db().spaces(actor.id).map(s => view(s, actor)),
      computers: devices(actor.id).map(pc => ({ address: pc.address, name: pc.name, online: pc.online, local: pc.credentialHash === actor.credentialHash })) };
  }
  function stillGranted(spaceId, actor, grants) {
    const item = member(spaceId, actor);
    if (!grants.every(g => item.grants.some(saved => saved.id === g.id && saved.owner === g.owner))) denied();
  }
  function invite(body, actor) {
    const code = label(body.code, 128);
    if (!/^rabi-[a-zA-Z0-9_-]{32}$/.test(code)) invalid();
    const space = db().invited(code);
    if (!space) fail(404, 'WORKSPACE_INVITE_INVALID');
    if (body.action === 'preview') return { name: space.name, creator: accountLabel(actor.profile(space.creator)),
      count: space.members.length, joined: space.members.includes(actor.id) };
    if (!space.members.includes(actor.id)) {
      if (space.members.length >= 100 || db().spaces(actor.id).length >= 100) tooMany();
      space.members.push(actor.id);
      delete space.invite;
      commit(space);
    }
    return { spaceId: space.id };
  }
  async function add(principal, actor, body) {
    const { spaceId, address, choices, canSend } = body;
    if (typeof canSend !== 'boolean' || !Array.isArray(choices) || choices.length < 1 || choices.length > 100) invalid();
    const selected = choices.map(choice);
    const pc = target(actor.id, address);
    const info = await remote(principal, actor.id, address, { action: 'resolve', choices: selected }, () => member(spaceId, actor.id));
    // No asynchronous gap between reading the current membership and saving the resulting grants.
    const item = member(spaceId, actor.id);
    for (const scope of selected) {
      const value = info.choices?.find(verified => sameChoice(scope, verified));
      if (!value?.name || !value.provider) missing();
      const duplicate = item.grants.find(g => g.owner === actor.id && g.address === address && sameChoice(g, scope));
      if (duplicate && duplicate.canSend === (canSend && value.canSend === true)) continue;
      if (duplicate) item.grants.splice(item.grants.indexOf(duplicate), 1);
      item.grants.push({ ...scope, id: randomUUID(), owner: actor.id, address, device: pc.name,
        name: label(value.name, 300), provider: label(value.provider), label: label(value.label), canSend: canSend && value.canSend === true });
    }
    if (item.grants.length > 500) tooMany();
    commit(item);
    return { spaceId };
  }

  async function sessions(principal, actor, spaceId) {
    const spaces = spaceId ? [member(spaceId, actor.id)] : db().spaces(actor.id);
    const groups = new Map(), sessions = new Map(), unavailable = [];
    for (const item of spaces) for (const g of item.grants) {
      const set = groups.get(g.address) ?? [];
      set.push({ space: item, g });
      groups.set(g.address, set);
    }
    const queue = [...groups.values()];
    async function drain() {
      while (queue.length) {
        const group = queue.shift();
        const { owner, address } = group[0].g;
        const mine = owner === actor.id;
        const checks = new Map();
        for (const { space, g } of group) {
          if (!checks.has(space.id)) checks.set(space.id, []);
          checks.get(space.id).push(g);
        }
        const check = () => { for (const [id, grants] of checks) stillGranted(id, actor.id, grants); };
        const command = { action: 'sessions', mine, grants: group.map(({ g }) => ({ ...choice(g), id: g.id })) };
        let data;
        try { data = await remote(principal, owner, address, command, check); }
        catch (e) {
          if ([401, 403].includes(e.status)) throw e;
          unavailable.push(...group.map(({ g }) => g.id));
          continue;
        }
        if (!Array.isArray(data.sessions)) missing();
        const scopes = new Map(group.map(pair => [pair.g.id, pair]));
        for (const id of data.unavailable ?? []) if (scopes.has(id)) unavailable.push(id);
        for (const row of data.sessions) {
          if (!key(row.threadKey) || !Array.isArray(row.grantIds)) continue;
          for (const id of row.grantIds) {
            const pair = scopes.get(id);
            if (!pair || pair.g.sourceId !== row.sourceId || pair.g.provider !== row.provider) continue;
            const { space, g } = pair;
            const key = sourceKey(owner, address, g.sourceId, row.threadKey);
            const session = sessions.get(key) ?? { key, threadKey: row.threadKey,
              title: label(row.title, 300), project: label(row.project, 160), provider: g.provider, label: g.label,
              owner: accountLabel(actor.profile(owner)), mine, device: g.device, updatedAt: label(row.updatedAt, 64),
              state: ['running', 'waiting', 'idle'].includes(row.state) ? row.state : undefined,
              ...(mine && row.native ? { native: { ...row.native, local: devices(owner).some(d => d.address === address && d.credentialHash === actor.credentialHash) } } : {}),
              access: [] };
            const canSend = g.canSend && row.canSend === true;
            const existing = session.access.find(item => item.spaceId === space.id);
            if (!existing) session.access.push({ spaceId: space.id, name: space.name, grantId: id, canSend });
            else if (canSend && !existing.canSend) Object.assign(existing, { canSend, grantId: id });
            sessions.set(key, session);
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, queue.length) }, drain));
    current(principal);
    for (const item of spaces) stillGranted(item.id, actor.id, item.grants);
    return { sessions: [...sessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), unavailable };
  }
  async function conversation(principal, actor, body) {
    const { action, spaceId, grantId, threadKey } = body;
    if (!key(threadKey)) invalid();
    const space = member(spaceId, actor.id);
    const g = space.grants.find(item => item.id === grantId);
    if (!g) denied();
    const thread = sourceKey(g.owner, g.address, g.sourceId, threadKey);
    const run = params => remote(principal, g.owner, g.address, { action, scope: choice(g), threadKey, ...params },
      () => stillGranted(spaceId, actor.id, [g]));
    if (action === 'read') {
      const cursor = body.cursor;
      if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 2048)) invalid();
      const result = await run({ cursor });
      if (!Array.isArray(result.messages)) missing();
      const seen = new Set();
      const messages = result.messages.flatMap(row => {
        if (!['user', 'assistant'].includes(row.role) || typeof row.text !== 'string') return [];
        const event = { role: row.role, text: row.text.slice(0, 200000), id: label(row.id, 150), time: label(row.time, 64) };
        if (row.role === 'user' && /^webchat-[a-f0-9]{32}$/.test(row.deliveryId)) {
          const receipt = db().receipt(row.deliveryId);
          if (receipt?.thread === thread && receipt.digest === messageHash(row.text) && receipt.state !== 'failed') {
            if (seen.has(row.deliveryId)) return [];
            seen.add(row.deliveryId);
            if (receipt.state === 'uncertain') db().record(receipt.id, 'accepted');
            event.sender = { id: userId(space, receipt.account), name: accountLabel(actor.profile(receipt.account)), mine: receipt.account === actor.id };
            if (event.sender.mine) event.deliveryId = row.deliveryId;
            if (row.queued === true) event.queued = true;
          }
        }
        return [event];
      });
      return { messages, nextCursor: label(result.nextCursor, 2048) || undefined, canSend: g.canSend && result.canSend === true };
    }
    if (!g.canSend) fail(403, 'WORKSPACE_READ_ONLY');
    if (typeof body.requestId !== 'string' || !/^[a-z0-9-]{16,80}$/i.test(body.requestId)) invalid();
    const deliveryId = 'webchat-' + hash([actor.id, body.requestId]).slice(0, 32);
    const receipt = db().receipt(deliveryId);
    if (receipt && (receipt.account !== actor.id || receipt.thread !== thread)) denied();
    if (action === 'receipt') return { deliveryId, state: receipt?.state ?? 'unknown' };
    if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 50000) invalid();
    const prompt = body.prompt.trim();
    const digest = messageHash(prompt);
    if (receipt) {
      if (receipt.digest !== digest) fail(409, 'WORKSPACE_REQUEST_CONFLICT');
      return { deliveryId, state: receipt.state };
    }
    target(g.owner, g.address);
    db().reserve(deliveryId, actor.id, thread, digest);
    let state = 'uncertain';
    try {
      const result = await run({ deliveryId, prompt });
      if (['accepted', 'queued', 'failed'].includes(result.state)) state = result.state;
    } catch (e) {
      if (e.code === 'WORKSPACE_READ_ONLY' || e.code === 'WORKSPACE_SOURCE_UNAVAILABLE') state = 'failed';
      else if ([401, 403].includes(e.status)) throw e;
    }
    if (state !== 'uncertain') db().record(deliveryId, state);
    if (state !== 'failed') notify(member(spaceId, actor.id).members);
    return { deliveryId, state };
  }

  async function execute(principal, body, signal) {
    const actor = current(principal);
    const { action, spaceId } = body ?? {};
    switch (action) {
      case 'claim': {
        const lease = tickets.get(body.ticket);
        if (!lease || lease.claimed || now() > lease.deadline || actor.id !== lease.owner || !actor.credentialHash ||
            actor.credentialHash !== lease.credential) denied();
        lease.guard();
        lease.claimed = true;
        return lease.command;
      }
      case 'list': return list(actor);
      case 'watch': return watch(principal, actor, body.cursor, signal);
      case 'activity': return activity(actor, body.grantIds);
      case 'preview': case 'join': return invite(body, actor);
      case 'catalog': {
        const result = await remote(principal, actor.id, body.address, { action }, () => {});
        return { sources: result.sources ?? [] };
      }
      case 'create': {
        const name = label(body.name, 81);
        if (!name || name.length > 80 || /[\x00-\x1f]/.test(name)) invalid();
        if (db().spaces(actor.id).length >= 100) tooMany();
        const item = { id: randomUUID(), name, creator: actor.id, members: [actor.id], grants: [] };
        commit(item);
        return { spaceId: item.id };
      }
      case 'add': return add(principal, actor, body);
      case 'sessions': return sessions(principal, actor, spaceId);
      case 'read': case 'send': case 'receipt': return conversation(principal, actor, body);
    }
    const item = member(spaceId, actor.id);
    const admin = item.creator === actor.id;
    if (action === 'removeSource') {
      const grant = item.grants.find(g => g.id === body.grantId);
      if (!grant || (!admin && grant.owner !== actor.id)) denied();
      item.grants = item.grants.filter(g => g.id !== grant.id);
    } else if (action === 'leave' || action === 'removeMember') {
      if (action === 'removeMember' && !admin) denied();
      const id = action === 'leave' ? actor.id : item.members.find(x => userId(item, x) === body.memberId);
      if (!id || id === item.creator) denied();
      item.members = item.members.filter(x => x !== id);
      item.grants = item.grants.filter(g => g.owner !== id);
      delete item.invite;
    } else {
      if (!admin) denied();
      if (action === 'delete') { db().delete(spaceId); notify(item.members); return {}; }
      if (action === 'invite') {
        const code = 'rabi-' + secret();
        item.invite = hash(code);
        commit(item);
        return { code };
      }
      if (action !== 'revokeInvite') invalid();
      delete item.invite;
    }
    commit(item);
    return {};
  }
  return { execute, close() {
    for (const ch of channels.values()) for (const wake of ch.listeners) wake();
    channels.clear();
    storage?.close();
  } };
}
