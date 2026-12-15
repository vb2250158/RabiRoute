"""One authenticated desktop-control lease. Media goes straight to the native peer."""
import asyncio
import http.client
import json
import os
import re
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from aiortc.jitterbuffer import JitterBuffer
from aiortc import RTCConfiguration, RTCPeerConnection, RTCRtpReceiver, RTCSessionDescription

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
    # before ICE starts. 1024 packets cover the sender's bounded access unit.
    if not hasattr(video.receiver, "_RTCRtpReceiver__jitter_buffer"):
        raise RuntimeError("请重新安装匹配版本的桌面渲染模块")
    video.receiver._RTCRtpReceiver__jitter_buffer = JitterBuffer(capacity=1024, is_video=True)
    video.setCodecPreferences([c for c in RTCRtpReceiver.getCapabilities("video").codecs
                               if c.mimeType.lower() == "video/h264" and c.parameters.get("profile-level-id") == "42e01f"])
    await peer.setLocalDescription(await peer.createOffer())
    sdp = peer.localDescription.sdp
    # Older nodes validate the JSON fps field before reading the SDP.
    if fps > 60:
        sdp += f"a=x-rabi-desktop-fps:{fps}\r\n"
    return {"sdp": sdp, "fps": min(60, fps)}


def negotiated_fps(sdp, requested):
    match = re.search(r"^a=x-rabi-desktop-fps:(\d+)\r?$", sdp, re.M)
    return requested if match and int(match[1]) == requested else min(requested, 60)


class Session:
    def __init__(self, config, view):
        self.config, self.view = config, view
        self.stopped = asyncio.Event()
        self.actions = asyncio.Queue(maxsize=128)
        self.source = self.control = None
        self.last_frame = 0
        self.frames = 0

    def enqueue(self, action):
        if self.source is None or self.stopped.is_set():
            return
        if self.actions.full():
            self.view.notice.emit("输入队列已满，已停止控制")
            self.stopped.set()
            return
        self.actions.put_nowait((action, self.source))

    async def inputs(self):
        deferred = None
        while True:
            action, source = deferred or await self.actions.get()
            deferred = None
            while action["type"] == "move" and not self.actions.empty():
                item = self.actions.get_nowait()
                if item[0]["type"] != "move":
                    deferred = item
                    break
                action, source = item
            payload = {"requestId": uid(), "actions": [action]}
            if action["type"] not in ("keyDown", "keyUp", "text", "wait"):
                payload["source"] = source
            result = await self.manager.call("input.execute", controlSessionId=self.control,
                                             webLiveInput=True, inputMode="shared", **payload)
            if result.get("state") not in ("injected", "completed"):
                raise RuntimeError("输入未确认，请重新连接")

    async def receive(self, track):
        while True:
            frame = await track.recv()
            self.last_frame = time.monotonic()
            self.frames += 1
            self.view.publish(frame)

    async def stream(self, peer):
        fps = self.config["fps"]
        request = dict(scope="virtual", maxWidth=self.config["maxWidth"], desktopImageFormat="jpeg",
                       controlSessionId=self.control)
        video = await offer(peer, fps)
        image = await self.manager.call("screen.capture", **request, desktopVideoOffer=video)
        answer = image.get("desktopVideoAnswer", {}).get("sdp")
        layout = image["source"]["layoutRevision"]
        if answer:
            await peer.setRemoteDescription(RTCSessionDescription(sdp=answer, type="answer"))
            self.view.rate.emit(negotiated_fps(answer, fps))
        first = time.monotonic()
        while not self.stopped.is_set():
            if layout != image["source"]["layoutRevision"]:
                raise RuntimeError("显示器布局已更改，请重新连接")
            if not answer and image.get("data"):
                self.view.publish(image["data"])
                self.frames += 1
                self.view.rate.emit(0)
            if not answer or self.last_frame:
                self.source = image["source"]
            if answer and time.monotonic() - (self.last_frame or first) > 9:
                raise RuntimeError("视频流中断，请重新连接或使用浏览器渲染")
            await asyncio.sleep(1.0 if answer else 1 / min(15, fps))
            if self.stopped.is_set():
                break
            image = await self.manager.call("screen.capture", **request, **({"desktopVideoMetadata": True} if answer else {}))

    async def run(self):
        self.manager = await asyncio.to_thread(Manager, self.config)
        self.view.theme.emit(*await asyncio.to_thread(self.manager.desktop_theme))
        if self.stopped.is_set():
            return
        begin = uid()
        peer = RTCPeerConnection(RTCConfiguration(iceServers=[]))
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
            peer.addTransceiver("video", direction="recvonly")
            media_error = asyncio.get_running_loop().create_future()

            @peer.on("track")
            def on_track(track):
                async def consume():
                    try:
                        await self.receive(track)
                    except Exception as error:
                        if not media_error.done():
                            media_error.set_result(error)
                tasks.append(asyncio.create_task(consume()))

            tasks.extend(asyncio.create_task(job) for job in (self.inputs(), self.stream(peer), self.stopped.wait()))
            done, _ = await asyncio.wait([*tasks, media_error], return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                if task is media_error:
                    raise RuntimeError("远端视频已结束")
                task.result()
        finally:
            self.source = None
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await peer.close()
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
