"""One authenticated desktop-control lease. Media goes straight to the native peer."""
import asyncio
import http.client
import json
import os
import re
import socket
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from aiortc.jitterbuffer import JitterBuffer, JitterFrame
from aiortc import RTCBundlePolicy, RTCConfiguration, RTCPeerConnection, RTCRtpReceiver, RTCSessionDescription

RATES = (5, 10, 15, 24, 30, 60, 90, 120, 144, 165, 240)


def uid():
    return str(uuid.uuid4())


class Manager:
    def __init__(self, config):
        self.config = config
        self.session = uid()
        self.endpoint = Path(os.environ["LOCALAPPDATA"]) / "Programs/RabiRoute/manager-endpoint.json"
        self.base = self.discover()
        self.target = {"kind": "computer", "instanceId": config["instanceId"]}
        if config.get("ownerDeviceId"):
            self.target["ownerDeviceId"] = config["ownerDeviceId"]

    def discover(self):
        record = json.loads(self.endpoint.read_text(encoding="utf-8-sig"))
        url = urlsplit(record["managerBaseUrl"])
        if url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost", "::1"):
            raise RuntimeError("本机服务地址不可用")
        if url.port != self.config["port"]:
            raise RuntimeError("服务已切换，请刷新设备列表")
        con = http.client.HTTPConnection(url.hostname, url.port, timeout=8)
        try:
            con.request("GET", "/meta")
            meta = json.load(con.getresponse())
            if (not all(record.get(k) and meta.get(k) == record[k] for k in ("managerInstanceId", "applicationGenerationId"))
                    or not meta["health"]["live"] or meta["health"]["state"] not in ("healthy", "degraded")):
                raise RuntimeError("本机服务正在切换")
        finally:
            con.close()
        return url

    def desktop_theme(self):
        con = http.client.HTTPConnection(self.base.hostname, self.base.port, timeout=3)
        try:
            con.request("GET", "/api/desktop/settings")
            data = json.load(con.getresponse())["data"]
            theme = data.get("theme", "system")
            custom = next((item for item in data.get("customThemes", []) if item["id"] == theme), None)
            return theme, custom
        except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
            return "system", None
        finally:
            con.close()

    def send(self, action, body):
        request = dict(body, target=self.target, action=action, webSessionToken=self.session)
        headers = {"Content-Type": "application/json", "Origin": "http://" + self.base.netloc}
        if action in ("control.status", "screen.capture"):
            headers["x-rabiroute-web-desktop-poll"] = "1"
        con = http.client.HTTPConnection(self.base.hostname, self.base.port,
                                         timeout=35 if action in ("control.begin", "screen.capture") else 9)
        try:
            con.request("POST", "/api/device-control/execute", json.dumps(request).encode(), headers)
            response = con.getresponse()
            value = json.load(response)
            if response.status != 200 or value.get("code") != 0:
                raise RuntimeError(str(value.get("message") or "远程请求失败")[:140])
            return value["data"]
        finally:
            con.close()

    async def call(self, action, **body):
        return await asyncio.to_thread(self.send, action, body)


async def offer(peer, fps):
    video = peer.getTransceivers()[0]
    # aiortc 1.14 has no public sizing option. A desktop IDR can exceed its
    # 128-packet limit. Leave prefetch at zero and change only this video receiver
    # before ICE starts. 4096 packets cover the sender's bounded access unit.
    if not hasattr(video.receiver, "_RTCRtpReceiver__jitter_buffer"):
        raise RuntimeError("请重新安装匹配版本的桌面渲染模块")
    video.receiver._RTCRtpReceiver__jitter_buffer = DesktopBuffer()
    video.setCodecPreferences([c for c in RTCRtpReceiver.getCapabilities("video").codecs
                               if c.mimeType.lower() == "video/h264" and c.parameters.get("profile-level-id") == "42e01f"])
    await peer.setLocalDescription(await peer.createOffer())
    # aioice defaults to a 256 KiB socket. A high-detail IDR can fill it
    # while Windows is painting or scheduling the decoder. Increase only this
    # receiver's host sockets, without adding a frame of playout buffering.
    ice = video.receiver.transport.transport
    for protocol in getattr(getattr(ice, "_connection", None), "_protocols", ()):
        transport = getattr(protocol, "transport", None)
        sock = transport.get_extra_info("socket") if transport else None
        if sock:
            try:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 * 1024 * 1024)
            except OSError:
                pass
    sdp = peer.localDescription.sdp
    # Older nodes validate the JSON fps field before reading the SDP.
    if fps > 60:
        sdp += f"a=x-rabi-desktop-fps:{fps}\r\n"
    return {"sdp": sdp, "fps": min(60, fps)}


def negotiated_fps(sdp, requested):
    match = re.search(r"^a=x-rabi-desktop-fps:(\d+)\r?$", sdp, re.M)
    return requested if match and int(match[1]) == requested else min(requested, 60)


class DesktopBuffer(JitterBuffer):
    """Keep aiortc's sequence checks; release contiguous pictures on their RTP marker."""

    def __init__(self):
        super().__init__(capacity=4096, is_video=True)
        self.scanned = 0
        self.start = None
        self.gap_started = None
        self.furthest = 0
        self.waiting_for_key = False
        self.last_pli = -float("inf")

    def add(self, packet):
        now = time.monotonic()
        if self._origin is not None:
            delta = (packet.sequence_number - self._origin) & 0xffff
            if delta >= 0x8000:  # packet recovered too late to display
                return False, None
            self.furthest = max(self.furthest, delta)
            if delta > self.scanned and self.gap_started is None:
                self.gap_started = now
            if delta >= self.capacity or self.gap_started is not None and now - self.gap_started >= .060:
                # Waiting for the ring to fill can freeze a quiet desktop for
                # seconds. Allow a short NACK recovery, then seek a fresh SPS.
                self.waiting_for_key = True
                self._packets = [None] * self.capacity
                self._origin = self.start = self.gap_started = None
                self.scanned = self.furthest = 0
        if self.waiting_for_key:
            if not re.search(b"\x00\x00\x01[\x07\x27\x47\x67]", packet._data):
                if now - self.last_pli >= .35:
                    self.last_pli = now
                    return True, None
                return False, None
            self.waiting_for_key = False
        pli, frame = super().add(packet)
        if frame:
            self.furthest = 0
        if frame or self.scanned > self.furthest:
            self.gap_started = None
        return pli, frame

    def _remove_frame(self, sequence_number):
        if self.start != self._origin:
            self.start, self.scanned = self._origin, 0
        first = self._packets[self.start % self.capacity]
        if first is None:
            return None
        while self.scanned < self.capacity:
            item = self._packets[(self.start + self.scanned) % self.capacity]
            if item is None:
                return None
            if item.timestamp != first.timestamp:
                break  # Compatible with senders that only provide a timestamp boundary.
            self.scanned += 1
            if item.marker:
                break
        data = b"".join(self._packets[(self.start + i) % self.capacity]._data for i in range(self.scanned))
        self.remove(self.scanned)
        self.start, self.scanned = None, 0
        return JitterFrame(data=data, timestamp=first.timestamp)


class DirectInput:
    """Reliable ordered channel. Never repeat an unacknowledged input on HTTP."""

    def __init__(self, peer):
        self.channel = channel = peer.createDataChannel("rabi.desktop.input.v1", ordered=True)
        self.ready = False
        self.pending = None
        self.request = None

        @channel.on("open")
        def probe():
            channel.send('{"type":"probe"}')

        @channel.on("close")
        def closed():
            self.ready = False
            if self.pending is not None and not self.pending.done():
                self.pending.set_exception(RuntimeError("输入回执中断，已停止控制"))

        @channel.on("message")
        def receive(raw):
            try:
                message = json.loads(raw)
            except (ValueError, TypeError):
                return
            if not isinstance(message, dict):
                return
            if message.get("type") == "ready":
                self.ready = True
            elif (message.get("type") == "result" and message.get("requestId") == self.request
                  and self.pending is not None and not self.pending.done()):
                self.pending.set_result(message)

    async def send(self, payload):
        if not self.ready or self.channel.readyState != "open":
            return None
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        if len(data.encode()) > 16 * 1024:
            return None
        self.pending = asyncio.get_running_loop().create_future()
        self.request = payload["requestId"]
        try:
            self.channel.send(data)
            return await asyncio.wait_for(self.pending, 5)
        except asyncio.TimeoutError as error:
            raise RuntimeError("输入回执超时，已停止控制") from error
        finally:
            self.pending = self.request = None


def auto_rate(hz):
    # A 59.94 Hz monitor reports as 60, and a 143.97 Hz panel as 144.
    return max((rate for rate in RATES if rate <= round(hz)), default=60)


def display_request(displays, selected):
    if selected is None:
        return {"scope": "virtual"}
    if not any(display.get("displayId") == selected for display in displays):
        raise RuntimeError("显示器已更改，请重新连接")
    return {"scope": "display", "displayId": selected}


def bound_source(image):
    source, bound = image["source"], image.get("desktopVideoInputSource")
    epoch = image.get("desktopLayoutEpoch")
    if (not isinstance(bound, dict) or type(epoch) is not int or epoch < 0
            or bound.get("kind") != "desktop" or bound.get("coordinateSpace") != "capture"
            or bound.get("coordinateVariant") != "image" or not bound.get("desktopCoordinateId")
            or not all(bound.get(k) for k in ("frameId", "imageItemId", "layoutRevision"))
            or any(bound.get(k) != source.get(k) for k in
                   ("instanceId", "frameId", "imageItemId", "scope", "displayId", "layoutRevision", "width", "height"))
            or bound.get("width") != image.get("width") or bound.get("height") != image.get("height")):
        return None
    return bound


class Session:
    def __init__(self, config, view):
        self.config, self.view = config, view
        self.stopped = asyncio.Event()
        self.switch = asyncio.Event()
        self.actions = asyncio.Queue(maxsize=128)
        self.source = self.control = self.direct = None
        self.pending_move = None
        self.selected = None
        self.displays = []
        self.last_frame = 0
        self.frames = 0
        self.input_ms = None

    def select(self, display_id):
        if display_id != self.selected and not self.stopped.is_set():
            display_request(self.displays, display_id)
            self.selected = display_id
            self.switch.set()

    def enqueue(self, action):
        if self.source is None or self.switch.is_set() or self.stopped.is_set():
            return
        if self.pending_move is not None and action["type"] == "move":
            self.pending_move.update(action)
            return
        if self.actions.full():
            self.view.notice.emit("输入队列已满，已停止控制")
            self.stopped.set()
            return
        self.pending_move = action if action["type"] == "move" else None
        self.actions.put_nowait((action, self.source))

    async def inputs(self):
        while True:
            action, source = await self.actions.get()
            try:
                if action is self.pending_move:
                    self.pending_move = None
                payload = {"requestId": uid(), "actions": [action]}
                if action["type"] not in ("keyDown", "keyUp", "text", "wait"):
                    payload["source"] = source
                start = time.monotonic()
                result = await self.direct.send(payload) if self.direct else None
                if result is None:
                    result = await self.manager.call("input.execute", controlSessionId=self.control,
                                                     webLiveInput=True, inputMode="shared", **payload)
                if result.get("state") not in ("injected", "completed"):
                    raise RuntimeError("输入未确认，请重新连接")
                self.input_ms = round(1000 * (time.monotonic() - start))
            finally:
                self.actions.task_done()

    async def receive(self, track, source):
        while True:
            frame = await track.recv()
            self.last_frame = time.monotonic()
            self.frames += 1
            if not self.switch.is_set():
                self.source = source[0]
                self.view.publish(frame)

    async def wait(self, seconds):
        try:
            await asyncio.wait_for(self.switch.wait(), seconds)
        except asyncio.TimeoutError:
            pass

    async def video(self, request, fps, direct, fast):
        peer = RTCPeerConnection(RTCConfiguration(iceServers=[], bundlePolicy=RTCBundlePolicy.MAX_BUNDLE))
        receiver = None
        received_before = self.frames
        try:
            transceiver = peer.addTransceiver("video", direction="recvonly")
            self.direct = DirectInput(peer) if direct else None
            video = await offer(peer, fps)
            if fast:
                video["sdp"] += "a=x-rabi-lan:1\r\n"
            image = await self.manager.call("screen.capture", **request, desktopVideoOffer=video)
            if self.switch.is_set():
                return "switch"
            answer = image.get("desktopVideoAnswer", {}).get("sdp")
            if not answer:
                return "unsupported"
            try:
                await peer.setRemoteDescription(RTCSessionDescription(sdp=answer, type="answer"))
            except (ValueError, RuntimeError):
                return "retry"
            self.view.rate.emit(negotiated_fps(answer, fps))
            layout = image["source"]["layoutRevision"]
            grant = bound_source(image)
            source = [image["source"]]
            if grant:
                await self.confirm(image["desktopLayoutEpoch"])
                source[0] = grant
            self.last_frame = 0
            receiver = asyncio.create_task(self.receive(transceiver.receiver.track, source))
            first = time.monotonic()
            while not self.switch.is_set():
                await self.wait(1)
                if self.switch.is_set():
                    break
                if (receiver.done() or peer.connectionState in ("failed", "closed")
                        or time.monotonic() - (self.last_frame or first) > (5 if fast else 8)):
                    return "lost" if self.frames != received_before else "retry"
                if grant:
                    await self.confirm(image["desktopLayoutEpoch"])
                else:
                    update = await self.manager.call("screen.capture", **request, desktopVideoMetadata=True)
                    if layout != update["source"]["layoutRevision"]:
                        raise RuntimeError("显示器布局已更改，请重新连接")
                    if image.get("desktopVideoMetadataSupported") and not update.get("desktopVideoMetadata"):
                        return "lost"
                    source[0] = update["source"]
            return "switch"
        finally:
            self.source = None
            if receiver:
                receiver.cancel()
                await asyncio.gather(receiver, return_exceptions=True)
            if not self.stopped.is_set():
                await self.actions.join()
            self.direct = None
            await peer.close()

    async def confirm(self, epoch):
        status = await self.manager.call("control.status", controlSessionId=self.control)
        if (status.get("state") != "active" or status.get("controlSessionId") != self.control
                or status.get("desktopVideoInputEpoch") != epoch):
            raise RuntimeError("远端控制或显示器布局已更改，请重新连接")

    async def screenshots(self, request, fps):
        self.view.rate.emit(0)
        layout = None
        retry = time.monotonic() + 20
        try:
            while not self.switch.is_set() and time.monotonic() < retry:
                start = time.monotonic()
                image = await self.manager.call("screen.capture", **request)
                if self.switch.is_set():
                    break
                if layout is not None and layout != image["source"]["layoutRevision"]:
                    raise RuntimeError("显示器布局已更改，请重新连接")
                layout = image["source"]["layoutRevision"]
                if image.get("data"):
                    self.frames += 1
                    self.source = image["source"]
                    self.view.publish(image["data"])
                await self.wait(max(.001, 1 / min(15, fps) - (time.monotonic() - start)))
        finally:
            self.source = None
            if not self.stopped.is_set():
                await self.actions.join()

    async def stream(self, direct):
        try:
            result = await self.manager.call("displays.list")
            self.displays = [item for item in result.get("displays", []) if item.get("displayId")]
        except (OSError, RuntimeError, http.client.HTTPException):
            self.displays = []
        primary = next((item for item in self.displays if item.get("primary")), None)
        if primary:
            self.selected = primary["displayId"]
        elif len(self.displays) == 1:
            self.selected = self.displays[0]["displayId"]
        while not self.stopped.is_set():
            self.switch.clear()
            self.view.monitors.emit(self.displays, self.selected)
            request = dict(**display_request(self.displays, self.selected), maxWidth=self.config["maxWidth"],
                           desktopImageFormat="jpeg", controlSessionId=self.control)
            fps = self.config["fps"]
            state = await self.video(request, fps, direct, True)
            if state == "switch":
                continue
            if state != "unsupported" or direct:
                # The retry uses regular ICE, no data channel and at most 60 fps.
                state = await self.video(request, min(fps, 60), False, False)
            if state != "switch":
                await self.screenshots(request, fps)

    async def run(self):
        self.manager = await asyncio.to_thread(Manager, self.config)
        self.view.theme.emit(*await asyncio.to_thread(self.manager.desktop_theme))
        if self.stopped.is_set():
            return
        begin = uid()
        tasks = []
        try:
            try:
                opened = await self.manager.call("control.begin", requestId=begin, captureAfter=False)
            except Exception:
                state = await self.manager.call("control.status")
                if state.get("requestId") == begin:
                    self.control = state.get("controlSessionId")
                raise
            if opened.get("state") != "active" or not opened.get("controlSessionId"):
                raise RuntimeError("未能进入远程控制")
            self.control = opened["controlSessionId"]
            if self.stopped.is_set():
                return
            if not opened.get("webLiveInput"):
                raise RuntimeError("此节点需要使用浏览器远控")
            tasks = [asyncio.create_task(job) for job in
                     (self.inputs(), self.stream(bool(opened.get("webInputChannel"))), self.stopped.wait())]
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            self.stopped.set()
            self.source = None
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if self.control:
                try:
                    result = await self.manager.call("control.end", controlSessionId=self.control)
                except Exception:
                    result = {}
                if result.get("state") not in ("ended", "absent"):
                    state = await self.manager.call("control.status", controlSessionId=self.control)
                    if state.get("state") == "active":
                        retry = await self.manager.call("control.end", controlSessionId=self.control)
                        if retry.get("state") not in ("ended", "absent"):
                            raise RuntimeError("退出状态待确认")
