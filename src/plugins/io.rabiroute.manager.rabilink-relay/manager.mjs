import { createImplementation, hostModules } from "./manager-runtime.mjs";
import { definePlugin } from "@rabiroute/plugin-sdk";
import { stageModelInput } from "./modelInputs.mjs";
export const activate = definePlugin({
    async activate(context) {
        const shared = context.services.require("host.manager.rabilink-relay@2");
        await shared.prepareModules(hostModules);
        const runtime = createImplementation(shared).createOwnedRuntime(shared);
        context.services.provide("manager.rabilink-relay@1", Object.freeze({
            instanceId: context.identity.instanceId,
            connection: runtime.connection,
            stageModelInput(file, mime, signal) {
                return stageModelInput(shared.rabiLinkHostAccount.relay(), file, mime, AbortSignal.any([signal, context.lifecycle.signal]));
            }
        }));
        for (const contribution of [])
            context.contributions.register(contribution);
        context.effects.add(async () => {
            const pendingEffects = [];
            const disposers = [];
            const disposeStartedEffects = async () => {
                let firstError;
                for (const dispose of [...disposers].reverse()) {
                    try { await dispose(); } catch (error) { firstError ??= error; }
                }
                if (firstError) throw firstError;
            };
            const ctx = Object.freeze({
                effect(starter, label) {
                    const pending = Promise.resolve().then(starter).then(dispose => {
                        if (typeof dispose !== "function") throw new Error(`Plugin effect did not return a disposer: ${label ?? "effect"}.`);
                        disposers.push(dispose);
                        return dispose;
                    });
                    pendingEffects.push(pending);
                    return pending;
                }
            });
            try {
        let stopped = false, published = false, previousSync;
        const synchronizations = new Set();
        const sync = () => {
            if (stopped || runtime.syncActiveRabiLinkRelay !== sync) return Promise.resolve();
            const work = Promise.resolve().then(() => {
                if (!stopped && runtime.syncActiveRabiLinkRelay === sync)
                    return runtime.syncRabiLinkRelayRuntime(sync);
            });
            synchronizations.add(work);
            void work.then(() => synchronizations.delete(work), () => synchronizations.delete(work));
            return work;
        };
        let video, peer;
        let peerUpgrades, peerHttp, peerControls, videoOperations, profileOperations;
        const preparations = new Set();
        const assertPreparing = () => {
            context.lifecycle.signal.throwIfAborted();
            if (stopped) throw new Error("RabiLink Relay preparation is retiring.");
        };
        const prepare = operation => {
            assertPreparing();
            const completion = Promise.resolve().then(() => { assertPreparing(); return operation(); });
            preparations.add(completion);
            void completion.then(() => preparations.delete(completion), () => preparations.delete(completion));
            return completion;
        };
        let stopping;
        const stopOwner = () => stopping ??= (async () => {
            stopped = true;
            // Factories and registration can finish after cancellation. Their
            // callbacks assign ownership before settling this join barrier.
            await Promise.allSettled([...preparations]);
            const ownsSharedRuntime = runtime.syncActiveRabiLinkRelay === sync;
            if (ownsSharedRuntime) runtime.syncActiveRabiLinkRelay = async () => {};
            peerUpgrades?.stopAccepting();
            peer?.stopAccepting();
            const retire = registration => Promise.resolve().then(() => registration.dispose());
            const operations = Promise.allSettled(
                [profileOperations, videoOperations, peerControls].filter(Boolean).map(retire)
            );
            // A proxy drain may depend on the old tunnel closing. Drain regular
            // operations first on replacement, then join the tunnel and proxies together.
            const native = (ownsSharedRuntime ? Promise.resolve() : operations).then(() => peer?.stop());
            const results = await Promise.allSettled([
                ...[peerHttp, peerUpgrades].filter(Boolean).map(retire),
                native,
                Promise.resolve().then(() => video?.stop()),
                ...synchronizations,
                ...(ownsSharedRuntime ? [
                    Promise.resolve().then(() => runtime.peerLanServer.stop()),
                    Promise.resolve().then(() => runtime.rabiLinkRelayRuntime.stop()),
                    Promise.resolve().then(() => runtime.rabiLinkAccountRuntime.stop())
                ] : [])
            ]);
            results.push(...await operations);
            const failure = results.find(result => result.status === "rejected");
            if (failure) throw failure.reason;
        })();
        context.effects.adopt(stopOwner, "prepared Manager RabiLink Relay owner");
        await ctx.effect(() => stopOwner, "stop Manager RabiLink Relay plugin");
        assertPreparing();
        video = runtime.createDirectVideoReceiver();
        await prepare(async () => { peer = await runtime.createPeerRuntime(); });
        await prepare(async () => { videoOperations = await runtime.managerPluginRoutes.registerOperationsAsync(context.identity.instanceId, runtime.createDirectVideoOperations(video), context.lifecycle.signal); });
        await prepare(async () => { profileOperations = await runtime.managerPluginRoutes.registerOperationsAsync(context.identity.instanceId, runtime.createRabiLinkAgentDeviceOperations(), context.lifecycle.signal); });
        assertPreparing();
        peerUpgrades = runtime.managerPluginRoutes.registerUpgrades(context.identity.instanceId, [peer.upgradeOperation]);
        peerHttp = runtime.managerPluginRoutes.registerHttpProxies(context.identity.instanceId, peer.httpOperations);
        await prepare(async () => { peerControls = await runtime.managerPluginRoutes.registerOperationsAsync(context.identity.instanceId, peer.operations, context.lifecycle.signal); });
        assertPreparing();
        context.publication.add({
            publish() {
                previousSync = runtime.syncActiveRabiLinkRelay;
                // Mark the attempt before calling the pointer owner so rollback
                // can undo a publish callback that throws after its first write.
                published = true;
                peer.publish();
                runtime.syncActiveRabiLinkRelay = sync;
            },
            rollback() {
                if (!published) return;
                if (runtime.syncActiveRabiLinkRelay === sync) runtime.syncActiveRabiLinkRelay = previousSync;
                peer.rollback();
                published = false;
            },
            async afterPublish({ signal, previousRetirement }) {
                await previousRetirement;
                signal.throwIfAborted();
                peer.start();
                if (runtime.managerListenerReady) await sync();
            }
        }, "publish Manager RabiLink Relay owner");

                await Promise.all(pendingEffects);
                return disposeStartedEffects;
            } catch (error) {
                await Promise.allSettled(pendingEffects);
                await disposeStartedEffects().catch(() => {});
                throw error;
            }
        }, "activate io.rabiroute.manager.rabilink-relay");
    }
}).activate;
