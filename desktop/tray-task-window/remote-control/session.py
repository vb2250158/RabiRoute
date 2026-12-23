"""One authenticated desktop-control lease. Media goes straight to the native peer."""
import asyncio
import http.client
import json
import os
import re
import socket
import subprocess
import sys
import time
import uuid
from collections import deque
from pathlib import Path
from queue import Queue
from threading import Condition
from urllib.parse import urlsplit

from aiortc.jitterbuffer import JitterBuffer, JitterFrame
from aiortc import RTCBundlePolicy, RTCConfiguration, RTCPeerConnection, RTCRtpReceiver, RTCSessionDescription

RATES = (5, 10, 15, 24, 30, 60, 90, 120, 144, 165, 240)


def uid():
    return str(uuid.uuid4())


class MacPermissionError(RuntimeError):
    """A refused control.begin can offer a fresh connection after a lease check."""
    sections = {"COMPUTER_MAC_INPUT_PERMISSION": "辅助功能",
                "COMPUTER_MAC_SCREEN_PERMISSION": "屏幕与系统录音"}

    def __init__(self, section):
        super().__init__(f"请在 Mac 的「{section}」中允许「RabiRoute 远程控制」")
        self.section = section
        self.can_retry = False


class InputFailure(RuntimeError):
    """Only a confirmed control.end allows the user to open a new lease."""
    can_retry = False


class DisplayChanged(Exception):
    """The current picture or its coordinate grant must be replaced."""


class ControlEnded(RuntimeError):
    """The original lease is gone. Only an explicit user action can start another."""
    can_retry = True


class Manager:
    def __init__(self, config):
        self.config = config
        self.session = uid()
        self.base = self.discover()
        self.target = {"kind": "computer", "instanceId": config["instanceId"]}
        if config.get("ownerDeviceId"):
            self.target["ownerDeviceId"] = config["ownerDeviceId"]

    def discover(self):
        root = Path(os.environ["LOCALAPPDATA"]) / "Programs/RabiRoute"
        # The cache may still describe startup if Windows prevented its replacement.
        # Only discover before acquiring a lease. Never replay commands on a new owner.
        try:
            return self._verify(json.loads((root / "manager-endpoint.json").read_bytes()))
        except (OSError, ValueError, RuntimeError, http.client.HTTPException):
            pass
        try:
            result = subprocess.run(
                [str(root / "RabiRouteHost.exe"), "--command", "status", "--json"],
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=True, timeout=8)
            status = json.loads(result.stdout)
            if not isinstance(status, dict) or status.get("ok") is not True:
                raise RuntimeError("本机服务尚未就绪")
            return self._verify(status)
        except (OSError, ValueError, subprocess.SubprocessError, http.client.HTTPException) as error:
            raise RuntimeError("无法确认本机服务，请稍后重试") from error

    def _verify(self, record):
        if not isinstance(record, dict) or not isinstance(record.get("managerBaseUrl"), str):
            raise RuntimeError("本机服务尚未就绪")
        url = urlsplit(record["managerBaseUrl"])
        if (url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost", "::1")
                or url.username is not None or url.password is not None
                or url.path not in ("", "/") or url.query or url.fragment):
            raise RuntimeError("本机服务地址不可用")
        if url.port != self.config["port"]:
            raise RuntimeError("服务已切换，请刷新设备列表")
        con = http.client.HTTPConnection(url.hostname, url.port, timeout=8)
        try:
            con.request("GET", "/meta")
            response = con.getresponse()
            if response.status != 200:
                raise RuntimeError("本机服务尚未就绪")
            meta = json.load(response)
            health = meta.get("health") if isinstance(meta, dict) else None
            if (not isinstance(health, dict) or health.get("live") is not True
                    or health.get("state") not in ("healthy", "degraded")
                    or meta.get("managerBaseUrl") not in (url.geturl(), url.geturl().rstrip("/"))
                    or not all(isinstance(record.get(k), str) and record[k] and meta.get(k) == record[k]
                               for k in ("managerInstanceId", "applicationGenerationId"))):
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
                message = str(value.get("message") or "远程请求失败")
                if action == "screen.capture" and (value.get("errorCode") == "COMPUTER_DESKTOP_LAYOUT_CHANGED"
                        or message in ("Capture displayId is absent from the current layout.",
                                       "The source display layout changed; observe again.",
                                       "The desktop media layout changed.", "Desktop layout changed.")):
                    raise DisplayChanged()
                if action == "control.begin":
                    code = value.get("errorCode")
                    section = MacPermissionError.sections.get(code) if isinstance(code, str) else None
                    # Older relays forward the Mac helper's message without its code.
                    if not section and not code:
                        section = next((name for name in MacPermissionError.sections.values()
                                        if f"隐私与安全性 → {name}中允许 「RabiRoute 远程控制」" in message), None)
                    if section:
                        raise MacPermissionError(section)
                raise RuntimeError(message if len(message) <= 1024 else message[:1023] + "…")
            return value["data"]
        finally:
            con.close()

    async def call(self, action, **body):
        return await asyncio.to_thread(self.send, action, body)


def ice_datagrams(receiver):
    ice = receiver.transport.transport
    for protocol in getattr(getattr(ice, "_connection", None), "_protocols", ()):
        transport = getattr(protocol, "transport", None)
        if transport is not None:
            yield transport


class IceReadBurst:
    """Drain a bounded burst from one viewer's Windows ICE socket."""

    def __init__(self, transport):
        self.transport = transport
        self.protocol = transport.get_protocol()
        self.read_one = transport._loop_reading
        self.size = transport.max_size

    @classmethod
    def enable(cls, transport):
        # The viewer ships CPython 3.13. Only its unconnected Proactor
        # datagram transport has the read ordering used below.
        if os.name != "nt" or sys.version_info[:2] != (3, 13) or sys.implementation.name != "cpython":
            return
        from asyncio import proactor_events

        if (type(transport) is not getattr(proactor_events, "_ProactorDatagramTransport", None)
                or "_loop_reading" in vars(transport) or transport.is_closing()
                or transport._address is not None or transport._sock.getblocking()
                or transport._sock.family not in (socket.AF_INET, socket.AF_INET6)):
            return
        transport._loop_reading = cls(transport)
        # This is a single datagram, independent of the kernel's receive queue.
        transport.max_size = min(transport.max_size, 65536)

    def detach(self):
        if self.transport._loop_reading is self:
            del self.transport._loop_reading
            self.transport.max_size = self.size

    def active(self):
        return (not self.transport.is_closing() and self.transport._loop_reading is self
                and self.transport.get_protocol() is self.protocol)

    def __call__(self, fut=None):
        if (fut is None or fut is not self.transport._read_fut or not self.active()
                or not fut.done() or fut.cancelled() or fut.exception() is not None):
            return self.read_one(fut)

        # This read has completed. The original callback posts the next
        # overlapped read before it dispatches the first packet. Read any
        # successors here, then deliver them after that first packet in order.
        packets = []
        error = None
        for _ in range(9):
            try:
                packets.append(self.transport._sock.recvfrom(self.transport.max_size))
            except (BlockingIOError, InterruptedError):
                break
            except OSError as exc:
                error = exc
                break
        try:
            self.read_one(fut)
        finally:
            for data, addr in packets:
                if not self.active():
                    break
                if data:  # Match Proactor's handling of empty datagrams.
                    try:
                        self.protocol.datagram_received(data, addr)
                    except Exception as exc:
                        asyncio.get_running_loop().call_exception_handler({
                            "message": "ICE datagram callback failed", "exception": exc,
                            "transport": self.transport, "protocol": self.protocol,
                        })
            if error is not None and self.active():
                self.protocol.error_received(error)


async def close_video(peer):
    loop = asyncio.get_running_loop()
    if os.name != "nt" or not isinstance(loop, asyncio.ProactorEventLoop):
        return await peer.close()

    for stream in peer.getTransceivers():
        for transport in ice_datagrams(stream.receiver):
            reader = getattr(transport, "_loop_reading", None)
            if isinstance(reader, IceReadBurst):
                reader.detach()

    # On Windows a final datagram can complete before its callback runs.
    # Proactor close() then waits for a writer that has already stopped.
    # ICE closes interfaces sequentially. Only finish this peer's closing
    # sockets, leaving peer.close() to receive every connection_lost callback.

    def finish_writes():
        nonlocal timer
        for stream in peer.getTransceivers():
            for transport in ice_datagrams(stream.receiver):
                if transport.is_closing() and (getattr(transport, "_write_fut", None) is not None
                                               or transport.get_write_buffer_size()):
                    transport.abort()
        timer = loop.call_later(.15, finish_writes)

    timer = loop.call_later(.15, finish_writes)
    try:
        await peer.close()
    finally:
        timer.cancel()


async def offer(peer, fps, buffer):
    video = peer.getTransceivers()[0]
    # aiortc 1.14 has no public sizing option. A desktop IDR can exceed its
    # 128-packet limit. Leave prefetch at zero and change only this video receiver
    # before ICE starts. 4096 packets cover the sender's bounded access unit.
    if not hasattr(video.receiver, "_RTCRtpReceiver__jitter_buffer"):
        raise RuntimeError("请重新安装匹配版本的桌面渲染模块")
    video.receiver._RTCRtpReceiver__jitter_buffer = buffer
    # The decoder thread takes its queue by reference when ICE starts.
    if isinstance(getattr(video.receiver, "_RTCRtpReceiver__decoder_queue", None), Queue):
        video.receiver._RTCRtpReceiver__decoder_queue = buffer.decode_queue
    video.setCodecPreferences([c for c in RTCRtpReceiver.getCapabilities("video").codecs
                               if c.mimeType.lower() == "video/h264" and c.parameters.get("profile-level-id") == "42e01f"])
    await peer.setLocalDescription(await peer.createOffer())
    # aioice defaults to a 256 KiB socket. A high-detail IDR can fill it
    # while Windows is painting or scheduling the decoder. Increase only this
    # receiver's host sockets, without adding a frame of playout buffering.
    for transport in ice_datagrams(video.receiver):
        IceReadBurst.enable(transport)
        sock = transport.get_extra_info("socket")
        if sock:
            try:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 * 1024 * 1024)
            except OSError:
                pass
    # The viewer already displays the OS cursor at the physical mouse position.
    # Keep its delayed copy out of the video when the sender supports it.
    sdp = peer.localDescription.sdp + "a=x-rabi-local-cursor:1\r\n"
    # Older nodes validate the JSON fps field before reading the SDP.
    if fps > 60:
        sdp += f"a=x-rabi-desktop-fps:{fps}\r\n"
    return {"sdp": sdp, "fps": min(60, fps)}


def negotiated_fps(sdp, requested):
    match = re.search(r"^a=x-rabi-desktop-fps:(\d+)\r?$", sdp, re.M)
    return requested if match and int(match[1]) == requested else min(requested, 60)


def independent_picture(data):
    """The first slice must be an IDR with both H.264 parameter sets."""
    sps = pps = False
    for match in re.finditer(b"\x00\x00\x01", data):
        pos = match.end()
        if pos + 1 >= len(data) or data[pos] & 0x80:
            return False
        kind = data[pos] & 31
        if kind == 7:
            sps = True
        elif kind == 8:
            pps = sps
        elif 1 <= kind <= 5:
            # first_mb_in_slice == 0 starts with an Exp-Golomb 1 bit.
            return kind == 5 and pps and bool(data[pos + 1] & 0x80)
    return False


class DecodeQueue:
    """Single RTP producer and aiortc 1.14's blocking decoder worker."""

    def __init__(self):
        self.ready = Condition()
        self.pending = deque()
        self.closed = False
        self.requested = False

    def put(self, item):
        with self.ready:
            if item is None:
                # BYE, disconnect and local stop all join the decoder after
                # this sentinel. Only the picture being decoded can still run.
                self.closed = True
                self.pending.clear()
            elif not self.closed:
                now = time.monotonic()
                self.pending.append((now, item))
                # aiortc maps only the first RTP timestamp before calling put.
                # Deliver any other complete pictures from that same gap fill
                # to the decoder in reference order, on the same mapped clock.
                if isinstance(item, tuple):
                    codec, frame = item
                    for delta, following in getattr(frame, "following", ()):
                        following.timestamp = frame.timestamp + delta
                        self.pending.append((now, (codec, following)))
            self.ready.notify()

    def get(self):
        with self.ready:
            while not self.pending and not self.closed:
                self.ready.wait()
            if self.closed:
                return None
            return self.pending.popleft()[1]

    def qsize(self):
        with self.ready:
            return len(self.pending)

    def needs_keyframe(self, now, data, last_pli):
        with self.ready:
            if not self.pending:
                return False
            age = now - self.pending[0][0]
            # Use a naturally arriving IDR first. Until then preserve every
            # reference, including on senders that ignore picture requests.
            if age >= .032 and independent_picture(data):
                self.pending.clear()
                self.requested = False
            elif age >= .080 and now - last_pli >= (1. if self.requested else .35):
                # Never ask faster than the loss recovery interval. Give an
                # unresponsive encoder a full second before asking it again.
                self.requested = True
                return True
            return False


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
        self.has_picture = False
        self.decode_queue = DecodeQueue()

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
            self.has_picture = True
            # The packet closing a gap can complete several pictures. The
            # next packet may not arrive until the desktop's idle refresh.
            if self.furthest >= 0:
                frame.following = []
                while self.furthest >= 0:
                    following = self._remove_frame(packet.sequence_number)
                    if following is None:
                        break
                    delta = (following.timestamp - frame.timestamp) & 0xffffffff
                    frame.following.append((delta, following))
            if self.decode_queue.needs_keyframe(now, frame.data, self.last_pli):
                self.last_pli = now
                pli = True
        if self.scanned > self.furthest:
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
        else:
            # A full ring without a marker or the next timestamp is incomplete.
            return None
        data = b"".join(self._packets[(self.start + i) % self.capacity]._data for i in range(self.scanned))
        self.remove(self.scanned)
        self.furthest -= self.scanned
        self.start, self.scanned = None, 0
        return JitterFrame(data=data, timestamp=first.timestamp)


class DirectInput:
    """Reliable ordered channel. Never repeat an unacknowledged input on HTTP."""

    MOVE_WINDOW = 4

    def __init__(self, peer):
        self.channel = channel = peer.createDataChannel("rabi.desktop.input.v1", ordered=True)
        self.ready = False
        self.move_window = 1
        self.pending = {}

        @channel.on("open")
        def probe():
            channel.send(json.dumps({"type": "probe", "moveWindow": self.MOVE_WINDOW}))

        @channel.on("close")
        def closed():
            self.ready = False
            for receipt in self.pending.values():
                if not receipt.done():
                    receipt.set_exception(InputFailure("输入回执中断，已停止控制"))

        @channel.on("message")
        def receive(raw):
            try:
                message = json.loads(raw)
            except (ValueError, TypeError):
                return
            if not isinstance(message, dict):
                return
            if message.get("type") == "ready" and not self.ready:
                self.ready = True
                if message.get("moveWindow") == self.MOVE_WINDOW:
                    self.move_window = self.MOVE_WINDOW
            elif message.get("type") == "result" and isinstance(message.get("requestId"), str):
                receipt = self.pending.get(message["requestId"])
                if receipt is not None and not receipt.done():
                    receipt.set_result(message)

    async def send(self, payload):
        if not self.ready or self.channel.readyState != "open":
            return None
        data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        if len(data.encode()) > 16 * 1024:
            return None
        request = payload["requestId"]
        receipt = self.pending[request] = asyncio.get_running_loop().create_future()
        try:
            self.channel.send(data)
            return await asyncio.wait_for(receipt, 5)
        except asyncio.TimeoutError as error:
            raise InputFailure("输入回执超时，已停止控制") from error
        finally:
            self.pending.pop(request, None)


def auto_rate(hz):
    # A 59.94 Hz mode may be reported as 59. Allow one Hz of headroom when
    # requesting the stream. Presentation still follows the actual screen.
    return max((rate for rate in RATES if rate <= hz + 1), default=60)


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


def merge_scroll(previous, action):
    # Qt reports signed 1/120 wheel ticks. Preserve their sum without merging
    # across a target change, an axis change or a direction reversal.
    if previous["type"] != "scroll" or any(previous.get(k) != action.get(k) for k in ("x", "y")):
        return False
    axes = ("deltaX", "deltaY")
    for axis in axes:
        a, b = previous.get(axis, 0), action.get(axis, 0)
        if (a > 0) != (b > 0) or (a < 0) != (b < 0):
            return False
    for axis in axes:
        if axis in action:
            previous[axis] = (round(previous.get(axis, 0) * 120) + round(action[axis] * 120)) / 120
    return True


class Session:
    def __init__(self, config, view):
        self.config, self.view = config, view
        self.stopped = asyncio.Event()
        self.switch = asyncio.Event()
        self.actions = asyncio.Queue(maxsize=128)
        self.source = self.control = self.direct = None
        self.owner = {}
        self.input_revoked = False
        self.refresh_pending = False
        self.reset_held = False
        self.motion_source = None
        self.local_cursor = False
        self.input_epoch = 0
        self.held_keys, self.held_buttons = set(), set()
        self.pending_pointer = None
        self.snapshot_inputs = None
        self.discard_inputs = False
        self.recovered_at = 0
        self.selected = None
        self.displays = []
        self.last_frame = 0
        self.frames = 0
        self.queue_ms = self.input_ms = None

    def select(self, display_id):
        # A menu opened before a hotplug can still deliver an obsolete choice.
        if (display_id != self.selected and not self.stopped.is_set()
                and (display_id is None or any(d["displayId"] == display_id for d in self.displays))):
            self.selected = display_id
            self.switch.set()

    def request_refresh(self):
        # Both the receiver and the input worker can notice the same change.
        # Only stream() may negotiate a replacement, after teardown completes.
        if not self.stopped.is_set() and not self.refresh_pending:
            self.refresh_pending = True
            self.switch.set()
            self.view.refreshing.emit()

    def input_stalled(self, now=None):
        # Even a static desktop normally refreshes twice a second. The input
        # channel can still report open after its video sender has disappeared.
        if self.discard_inputs:
            return True
        if self.snapshot_inputs is not None or not self.last_frame:
            return False
        return (time.monotonic() if now is None else now) - self.last_frame >= 2

    def held_release(self, action):
        return ((action["type"] == "release" and action["button"] in self.held_buttons)
                or (action["type"] == "keyUp" and self.held_keys.issuperset(action["keys"])))

    def enqueue(self, action, epoch=None):
        if (self.source is None or self.switch.is_set() or self.stopped.is_set()
                or (epoch is not None and epoch != self.input_epoch)):
            return
        kind = action["type"]
        if self.input_stalled() and not self.held_release(action):
            return
        immediate = kind == "move" and "durationMs" not in action
        if self.pending_pointer is not None and self.pending_pointer[1] is self.source:
            previous = self.pending_pointer[0]
            if immediate and previous["type"] == "move":
                previous.update(action)
                return
            if kind == "scroll" and merge_scroll(previous, action):
                return
        if self.actions.full():
            self.view.notice.emit("输入队列已满，已停止控制")
            self.stopped.set()
            return
        item = (action, self.source, time.monotonic())
        self.pending_pointer = item if immediate or kind == "scroll" else None
        if self.snapshot_inputs is not None and kind in ("move", "press", "release", "scroll"):
            # HTTP input is serial. The last pointer receipt for this picture
            # covers all earlier gestures referencing the same cached frame.
            self.snapshot_inputs[id(self.source)] = (item, asyncio.Event())
        self.actions.put_nowait(item)

    async def retire_source(self):
        # A reconnect keeps the same control lease. Finish gestures on the
        # outgoing channel before a new screen can accept input or heartbeats.
        source, self.source = self.source, None
        if self.stopped.is_set() or source is None:
            return
        # A recovered picture must not revive an old click while a receipt
        # drains. A normal monitor switch still finishes the whole gesture.
        self.discard_inputs = self.input_stalled()
        self.input_epoch += 1
        self.view.input_reset.emit(self.input_epoch)
        self.pending_pointer = None
        try:
            await self.actions.join()
            if self.refresh_pending:
                # The outgoing media grant is invalid even for mouse-up.
                # Release on the lease, after rechecking its owner.
                return
            for key in tuple(self.held_keys):
                await self.actions.put(({"type": "keyUp", "keys": [key]}, source, time.monotonic()))
            for button in tuple(self.held_buttons):
                await self.actions.put(({"type": "release", "button": button}, source, time.monotonic()))
            await self.actions.join()
        finally:
            self.discard_inputs = False

    def recover_expired_snapshot(self, result, payload):
        # These nodes report cache eviction by reason, before input injection.
        # Never infer that a timeout, a layout change or a partial action is safe.
        source = payload.get("source")
        if (self.snapshot_inputs is None or not source or not source.get("frameId")
                or "desktopCoordinateId" in source or not self.control
                or result.get("requestId") != payload["requestId"]
                or result.get("controlSessionId") != self.control
                or result.get("state") != "failed" or result.get("releaseState") != "released"
                or result.get("completedActions") != 0 or result.get("injectedEvents") != 0
                or result.get("reason") != "The referenced original source frame is no longer cached; observe the target again."):
            return False
        # Invalidate both the worker queue and any old Qt callbacks. Only a
        # capture started after this rejection can make the surface interactive.
        self.source = self.pending_pointer = None
        self.held_keys.clear()
        self.held_buttons.clear()
        # Screenshot input has one serial worker. Drain its unsent tail before
        # yielding, including commands queued in the very same clock tick.
        while not self.actions.empty():
            self.actions.get_nowait()
            self.actions.task_done()
        for _, done in self.snapshot_inputs.values():
            done.set()
        self.snapshot_inputs.clear()
        self.input_epoch += 1
        self.view.input_reset.emit(self.input_epoch)
        self.view.input_hint.emit("画面已过期，请在刷新后重新操作")
        return True

    def recover_changed_display(self, result, payload, direct):
        # The ordered channel binds the lease but omits its ID. HTTP must
        # identify both the lease and the exact input request that was rejected.
        if (not self.control or not payload.get("source")
                or result.get("requestId") != payload["requestId"]
                or result.get("controlSessionId", self.control if direct else None) != self.control
                or result.get("state") not in ("failed", "cancelled")
                or result.get("releaseState") not in (None, "released", "held")):
            return False
        reason = result.get("reason")
        # Older Windows web-input batches reject stale screenshots without
        # an error code. Require proof that this exact operation had no effect.
        if reason == "The source display layout changed; observe again.":
            source = payload["source"]
            if (direct or not source.get("frameId") or "desktopCoordinateId" in source
                    or result.get("errorCode") not in (None, "COMPUTER_INPUT_SOURCE_STALE")
                    or result.get("state") != "failed" or result.get("releaseState") != "released"
                    or result.get("completedActions") != 0 or result.get("injectedEvents") != 0):
                return False
        elif (result.get("errorCode") != "COMPUTER_DESKTOP_LAYOUT_CHANGED"
              and reason not in ("native-input-layout-changed", "The desktop media layout changed.",
                                 "The original desktop media source has ended.")):
            return False
        if result.get("releaseState") == "released":
            self.held_keys.clear()
            self.held_buttons.clear()
        else:
            self.reset_held = True
        self.request_refresh()
        return True

    async def transmit(self, item, windowed):
        try:
            if self.refresh_pending or self.input_revoked:
                return
            action, source, queued = item
            kind = action["type"]
            # A preceding receipt or move barrier may have outlived the video.
            # Only a press actually dispatched can require a matching release.
            stale = queued < self.recovered_at or self.input_stalled()
            if (stale or kind in ("release", "keyUp")) and not self.held_release(action):
                return
            if kind == "keyDown":
                self.held_keys.update(action["keys"])
            elif kind == "keyUp":
                self.held_keys.difference_update(action["keys"])
            elif kind == "press":
                self.held_buttons.add(action["button"])
            elif kind == "release":
                self.held_buttons.discard(action["button"])
            payload = {"requestId": uid(), "actions": [action]}
            if action["type"] not in ("keyDown", "keyUp", "text", "wait"):
                payload["source"] = source
            start = time.monotonic()
            # This is the first send of a release, after the move barrier.
            # Never resend an action that was already sent on the data channel.
            try:
                result = await self.direct.send(payload) if self.direct and not stale else None
                if windowed and result is None:
                    # Never let HTTP overtake an outstanding data-channel move.
                    raise InputFailure("输入通道中断，已停止控制")
            except InputFailure:
                # Hotplug may close the ordered channel before the status poll.
                # Drop only an unmodified cursor position, never a drag or click.
                if (kind == "move" and "durationMs" not in action and self.control
                        and source is self.motion_source and not self.held_keys and not self.held_buttons
                        and self.direct and not self.direct.ready):
                    self.request_refresh()
                    return
                raise
            sent_direct = result is not None
            if not sent_direct:
                try:
                    result = await self.manager.call("input.execute", controlSessionId=self.control,
                                                     webLiveInput=True, inputMode="shared", **payload)
                except (OSError, http.client.HTTPException, ValueError) as error:
                    raise InputFailure("输入回执中断，已停止控制") from error
            if not isinstance(result, dict):
                raise InputFailure("输入回执无效，已停止控制")
            if windowed and result.get("state") == "superseded":
                return
            if (windowed and self.refresh_pending and result.get("requestId") == payload["requestId"]
                    and result.get("state") == "cancelled" and not result.get("reason")):
                # The sender cancels its last buffered move when the preceding
                # move loses its display. No button or key uses this window.
                return
            if result.get("state") not in ("injected", "completed"):
                if self.recover_changed_display(result, payload, sent_direct):
                    return
                if self.recover_expired_snapshot(result, payload):
                    return
                raise InputFailure("输入未确认，已停止控制")
            self.queue_ms = round(1000 * (start - queued))
            self.input_ms = round(1000 * (time.monotonic() - start))
        finally:
            if self.snapshot_inputs:
                pending = self.snapshot_inputs.get(id(item[1]))
                if pending and pending[0] is item:
                    del self.snapshot_inputs[id(item[1])]
                    pending[1].set()
            self.actions.task_done()

    async def inputs(self):
        # Only overlapping, absolute positions for the current video grant may
        # supersede each other. Buttons, keys and scrolling are ordering barriers.
        moves = set()
        try:
            async with asyncio.TaskGroup() as group:
                while True:
                    item = await self.actions.get()
                    action, source, _ = item
                    windowed = (action["type"] == "move" and "durationMs" not in action
                                and source is self.motion_source
                                and self.direct is not None and self.direct.ready and self.direct.move_window > 1)
                    if moves and not windowed:
                        await asyncio.gather(*moves)
                    elif windowed and len(moves) >= self.direct.move_window:
                        # Keep coalescing this queued point until a slot is free.
                        await asyncio.wait(moves, return_when=asyncio.FIRST_COMPLETED)
                    if item is self.pending_pointer:
                        self.pending_pointer = None
                    if windowed:
                        task = group.create_task(self.transmit(item, True))
                        moves.add(task)
                        task.add_done_callback(moves.discard)
                    else:
                        await self.transmit(item, False)
        except ExceptionGroup as errors:
            # Surface the original failure and stop the session, even when no
            # subsequent event arrives to flush the final move.
            raise errors.exceptions[0] from None

    async def receive(self, track, source):
        while True:
            frame = await track.recv()
            now = time.monotonic()
            if self.source is not None and self.input_stalled(now):
                # The first new frame can beat the periodic video check.
                # Do not fold fresh wheel/move input into an expired action.
                self.recovered_at = now
                self.pending_pointer = None
            self.last_frame = now
            self.frames += 1
            if not self.switch.is_set():
                if not self.discard_inputs:
                    self.source = source[0]
                self.view.publish(frame)

    async def wait(self, seconds):
        try:
            await asyncio.wait_for(self.switch.wait(), seconds)
        except asyncio.TimeoutError:
            pass

    async def capture(self, request, **options):
        try:
            return await self.manager.call("screen.capture", **request, **options)
        except (TimeoutError, ConnectionError, http.client.HTTPException) as error:
            # Revalidate the control owner before requesting another picture.
            # This path never retries an input command or control.begin.
            raise DisplayChanged() from error

    async def video(self, request, fps, direct, fast):
        peer = RTCPeerConnection(RTCConfiguration(iceServers=[], bundlePolicy=RTCBundlePolicy.MAX_BUNDLE))
        receiver = None
        received_before = self.frames
        try:
            transceiver = peer.addTransceiver("video", direction="recvonly")
            self.direct = DirectInput(peer) if direct else None
            buffer = DesktopBuffer()
            video = await offer(peer, fps, buffer)
            if fast:
                video["sdp"] += "a=x-rabi-lan:1\r\n"
            image = await self.capture(request, desktopVideoOffer=video)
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
            self.local_cursor = "a=x-rabi-local-cursor:1" in answer.splitlines()
            layout = image["source"]["layoutRevision"]
            grant = bound_source(image)
            epoch = image["desktopLayoutEpoch"] if grant else None
            await self.confirm(epoch)
            source = [image["source"]]
            if grant:
                source[0] = grant
                self.motion_source = grant
            self.last_frame = 0
            receiver = asyncio.create_task(self.receive(transceiver.receiver.track, source))
            first = time.monotonic()
            seen_connected = False
            startup_grace = bool(fast and grant)
            while not self.switch.is_set():
                await self.wait(1)
                if self.switch.is_set() or self.stopped.is_set():
                    break
                # The sender can close video at the same time as the lease.
                # Even a successful JPEG capture does not prove control.
                await self.confirm(epoch)
                if self.switch.is_set() or self.stopped.is_set():
                    break
                if self.source is not None and self.input_stalled():
                    await self.retire_source()
                state = peer.connectionState
                timed_out = time.monotonic() - (self.last_frame or first) > (5 if fast else 8)
                # A late first poll or a picture still decoding can cost the fast path.
                # Share one extra receive turn and keep checking the control lease.
                if (timed_out and startup_grace and state == "connected" and not self.last_frame
                        and (not seen_connected or buffer.has_picture)):
                    timed_out = False
                    startup_grace = False
                seen_connected = seen_connected or state == "connected"
                if receiver.done() or state in ("failed", "closed") or timed_out:
                    return "lost" if self.frames != received_before else "retry"
                if not grant:
                    update = await self.capture(request, desktopVideoMetadata=True)
                    if layout != update["source"]["layoutRevision"]:
                        raise DisplayChanged()
                    if image.get("desktopVideoMetadataSupported") and not update.get("desktopVideoMetadata"):
                        raise DisplayChanged()
                    source[0] = update["source"]
            return "switch"
        except DisplayChanged:
            self.request_refresh()
            return "switch"
        except Exception as error:
            self.revoke_input(error)
        finally:
            if receiver:
                receiver.cancel()
                await asyncio.gather(receiver, return_exceptions=True)
            try:
                await self.retire_source()
            finally:
                self.motion_source = None
                self.local_cursor = False
                self.direct = None
                await close_video(peer)

    @staticmethod
    def ownership(status):
        source = status.get("source") if isinstance(status.get("source"), dict) else {}
        return {"request": status.get("requestId"), "source": source.get("id"),
                "connection": source.get("connectionId")}

    def revoke_input(self, error):
        # The decoder may take time to close. Invalidate queued input now,
        # including releases which no longer belong to a live control lease.
        self.input_revoked = True
        self.source = self.pending_pointer = None
        self.switch.set()
        raise error

    async def active_control(self):
        status = await self.manager.call("control.status", controlSessionId=self.control)
        if (isinstance(status, dict) and status.get("state") in ("ended", "absent")
                and status.get("controlSessionId") == self.control):
            self.control = None
            self.revoke_input(ControlEnded("远端控制会话已结束"))
        if (not isinstance(status, dict) or status.get("state") != "active"
                or status.get("controlSessionId") != self.control):
            self.revoke_input(RuntimeError("无法确认远端控制会话，已停止操作"))
        owner = self.ownership(status)
        if any(value and owner[key] != value for key, value in self.owner.items()):
            # Never send control.end to a different owner.
            self.control = None
            self.revoke_input(RuntimeError("远端控制权已变更，已停止操作"))
        if status.get("webLiveInput") is False:
            self.revoke_input(RuntimeError("远端已停用键鼠控制"))
        return status

    async def confirm(self, epoch=None):
        try:
            status = await self.active_control()
        except (TimeoutError, ConnectionError, http.client.HTTPException) as error:
            raise DisplayChanged() from error
        current = status.get("desktopVideoInputEpoch")
        if epoch is not None and (type(current) is not int or current != epoch):
            raise DisplayChanged()

    async def release_after_change(self):
        if not (self.held_buttons or self.held_keys or self.reset_held):
            return
        # An ordinary shared batch ends by releasing the lease's held input.
        # A wait needs no coordinate source and injects no new key or button.
        request = uid()
        try:
            receipt = await self.manager.call("input.execute", controlSessionId=self.control, requestId=request,
                                              inputMode="shared", actions=[{"type": "wait", "durationMs": 1}])
        except (OSError, http.client.HTTPException, RuntimeError, ValueError) as error:
            raise InputFailure("无法确认键鼠已释放") from error
        if (not isinstance(receipt, dict) or receipt.get("requestId") != request
                or receipt.get("controlSessionId") != self.control
                or receipt.get("state") not in ("injected", "completed")
                or receipt.get("releaseState") != "released" or receipt.get("injectedEvents") != 0):
            raise InputFailure("无法确认键鼠已释放")
        self.held_keys.clear()
        self.held_buttons.clear()
        self.reset_held = False

    async def screenshots(self, request, fps):
        self.view.rate.emit(0)
        layout = None
        start = time.monotonic()
        retry = start + 20
        verify_at = start
        self.snapshot_inputs = {}
        try:
            while not self.switch.is_set() and time.monotonic() < retry:
                # Keep one newer capture in flight, then pace JPEG polling to
                # avoid evicting the frame on which a queued click depends.
                # Under sustained pressure, allow a refresh every 250 ms.
                # Count capture time instead of adding a fixed delay.
                if self.snapshot_inputs:
                    item, done = next(iter(self.snapshot_inputs.values()))
                    remaining = .25 - (time.monotonic() - start)
                    if item[1] is not self.source and remaining > 0:
                        try:
                            await asyncio.wait_for(done.wait(), remaining)
                        except asyncio.TimeoutError:
                            pass
                        if self.switch.is_set() or self.stopped.is_set():
                            break
                epoch = self.input_epoch
                start = time.monotonic()
                image = await self.capture(request)
                if self.switch.is_set():
                    break
                if layout is not None and layout != image["source"]["layoutRevision"]:
                    raise DisplayChanged()
                layout = image["source"]["layoutRevision"]
                if time.monotonic() >= verify_at:
                    await self.confirm()
                    verify_at = time.monotonic() + 1
                    if self.switch.is_set() or self.stopped.is_set():
                        break
                if epoch != self.input_epoch:
                    continue
                if image.get("data"):
                    self.frames += 1
                    self.source = image["source"]
                    self.view.publish(image["data"])
                await self.wait(max(.001, 1 / min(15, fps) - (time.monotonic() - start)))
        except DisplayChanged:
            self.request_refresh()
        except Exception as error:
            self.revoke_input(error)
        finally:
            try:
                await self.retire_source()
            finally:
                self.snapshot_inputs = None

    async def read_displays(self):
        result = await self.manager.call("displays.list")
        return [item for item in result.get("displays", []) if item.get("displayId")]

    async def refresh_displays(self):
        await self.active_control()
        if self.stopped.is_set():
            return
        await self.release_after_change()
        displays = await self.read_displays()
        if not displays or self.stopped.is_set():
            # A disconnected monitor can be absent for several display events.
            # Do not change a single-screen selection to the virtual desktop.
            return
        if self.selected is not None and not any(d["displayId"] == self.selected for d in displays):
            self.selected = next((d for d in displays if d.get("primary")), displays[0])["displayId"]
        self.displays = displays
        self.refresh_pending = False

    async def stream(self, direct):
        try:
            self.displays = await self.read_displays()
        except (OSError, RuntimeError, http.client.HTTPException):
            self.displays = []
        primary = next((item for item in self.displays if item.get("primary")), None)
        if primary:
            self.selected = primary["displayId"]
        elif len(self.displays) == 1:
            self.selected = self.displays[0]["displayId"]
        retries = display_retries = 0
        initial_frames = self.frames
        while not self.stopped.is_set():
            self.switch.clear()
            if self.refresh_pending:
                # Never overlap offers. If a display keeps flapping, back off
                # and use the normal temporary screenshot path before retrying video.
                # Count consecutive *failed* offers, not independent hotplugs
                # on streams that already delivered new pictures.
                if self.frames > initial_frames:
                    retries = 0
                    initial_frames = self.frames
                delay = max(retries, display_retries)
                if delay:
                    await self.wait((.25, .75, 1.5, 3)[min(delay - 1, 3)])
                if self.stopped.is_set() or self.switch.is_set():
                    continue
                try:
                    await self.refresh_displays()
                except (OSError, http.client.HTTPException):
                    if display_retries >= 3:
                        raise RuntimeError("暂时无法联系远端，未能刷新画面") from None
                if self.refresh_pending:
                    display_retries += 1
                    continue
                display_retries = 0
                if self.stopped.is_set() or self.switch.is_set():
                    continue
                retries += 1
            initial_frames = self.frames
            self.view.monitors.emit(self.displays, self.selected)
            request = dict(**display_request(self.displays, self.selected), maxWidth=self.config["maxWidth"],
                           desktopImageFormat="jpeg", controlSessionId=self.control)
            fps = self.config["fps"]
            if retries >= 3:
                await self.screenshots(request, fps)
                if not self.refresh_pending:
                    retries = 0
                continue
            # A working fast path can survive a temporary interruption. Give it
            # one fresh offer on the same lease before giving up input or FPS.
            for _ in range(2):
                before = self.frames
                state = await self.video(request, fps, direct, True)
                if self.stopped.is_set():
                    return
                if (self.switch.is_set() or state != "lost" or self.frames == before
                        or not (direct or fps > 60)):
                    break
            if state == "switch" or self.switch.is_set():
                continue
            if state != "unsupported" or direct:
                # Compatibility path uses regular ICE, no data channel and at most 60 fps.
                state = await self.video(request, min(fps, 60), False, False)
            if state != "switch" and not self.switch.is_set() and not self.stopped.is_set():
                await self.screenshots(request, fps)

    async def run(self):
        self.manager = await asyncio.to_thread(Manager, self.config)
        self.view.theme.emit(*await asyncio.to_thread(self.manager.desktop_theme))
        if self.stopped.is_set():
            return
        begin = uid()
        tasks = []
        input_failure = None
        try:
            try:
                opened = await self.manager.call("control.begin", requestId=begin, captureAfter=False)
            except Exception as failure:
                try:
                    state = await self.manager.call("control.status")
                except Exception:
                    # Preserve the original refusal. An unknown lease must not be replayed.
                    state = {}
                if not isinstance(state, dict):
                    state = {}
                if state.get("requestId") == begin:
                    self.control = state.get("controlSessionId")
                if isinstance(failure, MacPermissionError):
                    failure.can_retry = not self.control and state.get("state") in ("absent", "ended")
                raise
            if opened.get("state") != "active" or not opened.get("controlSessionId"):
                raise RuntimeError("未能进入远程控制")
            self.control = opened["controlSessionId"]
            self.owner = self.ownership(opened)
            if self.stopped.is_set():
                return
            if not opened.get("webLiveInput"):
                raise RuntimeError("此节点需要使用浏览器远控")
            tasks = [asyncio.create_task(job) for job in
                     (self.inputs(), self.stream(bool(opened.get("webInputChannel"))), self.stopped.wait())]
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        except InputFailure as error:
            input_failure = error
            raise
        finally:
            self.stopped.set()
            self.source = None
            for task in tasks:
                task.cancel()
            # The owner stops input and video on control.end. Send it before
            # joining local decoder and transport teardown, which can block.
            try:
                if self.control:
                    await self.end_control()
                    if input_failure is not None:
                        input_failure.can_retry = True
            finally:
                await asyncio.gather(*tasks, return_exceptions=True)

    async def end_control(self):
        def confirmed(receipt):
            return (isinstance(receipt, dict) and receipt.get("state") in ("ended", "absent")
                    and receipt.get("controlSessionId", self.control) == self.control)

        try:
            result = await self.manager.call("control.end", controlSessionId=self.control)
        except Exception:
            result = {}
        if confirmed(result):
            return
        state = await self.manager.call("control.status", controlSessionId=self.control)
        if (isinstance(state, dict) and state.get("state") == "active"
                and state.get("controlSessionId") == self.control):
            state = await self.manager.call("control.end", controlSessionId=self.control)
        if not confirmed(state):
            raise RuntimeError("退出状态待确认")
