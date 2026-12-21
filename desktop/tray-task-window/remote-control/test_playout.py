"""Isolated video backlog and shutdown checks. UDP stays on loopback."""
import asyncio
import os
import socket
import sys
import unittest
from threading import Event, Thread
from types import SimpleNamespace
from unittest.mock import Mock, patch

from aioice.ice import Connection, StunProtocol
from aiortc import RTCConfiguration, RTCPeerConnection
from aiortc.rtp import RtpPacket
from aiortc.rtcrtpparameters import RTCRtpCodecParameters

from session import DecodeQueue, DesktopBuffer, IceReadBurst, close_video, ice_datagrams, independent_picture, offer


SPS = b"\0\0\0\1\x67\x42\0\x1f"
PPS = b"\0\0\1\x68\xce\x06"
IDR = b"\0\0\1\x65\x88\x84"
DELTA = b"\0\0\0\1\x41\xe0"
KEY = SPS + PPS + IDR


class PlayoutTests(unittest.TestCase):
    def setUp(self):
        self.clock = self.enterContext(patch("session.time"))
        self.clock.monotonic.return_value = 0.
        self.buffer = DesktopBuffer()
        self.queue = self.buffer.decode_queue

    def receive(self, at, seq, data, marker=True, stamp=None):
        self.clock.monotonic.return_value = at
        packet = RtpPacket(sequence_number=seq & 65535, timestamp=seq if stamp is None else stamp,
                           marker=int(marker))
        packet._data = data
        request, frame = self.buffer.add(packet)
        if frame is not None:
            self.queue.put(("h264", frame))
        return request

    def test_only_independent_idr_is_a_recovery_point(self):
        aud = b"\0\0\1\x09\xf0"
        sei = b"\0\0\1\x06\x01"
        self.assertTrue(independent_picture(aud + SPS + PPS + sei + IDR + IDR))
        for data in [b"", DELTA, SPS, IDR, PPS + IDR, SPS + IDR, PPS + SPS + IDR,
                     SPS + PPS + DELTA + IDR, SPS + PPS + IDR[:4],
                     SPS + PPS + b"\0\0\1\x65\x40", SPS + PPS + b"\0\0\1\xe5\x80"]:
            with self.subTest(data=data):
                self.assertFalse(independent_picture(data))

    def test_keep_reference_chain_until_final_fragment_across_wrap(self):
        self.receive(0, 65532, KEY)
        self.receive(.01, 65533, DELTA)
        self.assertFalse(self.receive(.5, 65534, SPS, False, 42))
        self.assertFalse(self.receive(1.6, 65535, PPS, False, 42))
        self.assertEqual(self.queue.qsize(), 2)
        self.assertFalse(self.receive(2.1, 65536, IDR, True, 42))
        self.assertEqual(self.queue.qsize(), 1)
        self.assertEqual(self.queue.get()[1].data, KEY)

    def test_preserve_fresh_frames_and_quiet_desktop(self):
        self.receive(0, 0, KEY)
        self.receive(.006, 1, DELTA)
        self.receive(.012, 2, KEY)
        self.assertEqual(self.queue.qsize(), 3)
        self.assertEqual([self.queue.get()[1].data for _ in range(3)], [KEY, DELTA, KEY])
        for i in range(3, 15):
            self.assertFalse(self.receive(i * .48, i, DELTA))
            self.assertEqual(self.queue.get()[1].data, DELTA)

    def test_congestion_requests_are_limited_and_do_not_drop_deltas(self):
        self.receive(0, 0, KEY)
        self.assertTrue(self.receive(.1, 1, DELTA))
        self.assertFalse(self.receive(.45, 2, DELTA))
        self.assertFalse(self.receive(.95, 3, SPS + IDR))
        self.assertTrue(self.receive(1.2, 4, DELTA))
        self.assertEqual(self.queue.qsize(), 5)
        self.assertFalse(self.buffer.waiting_for_key)
        self.assertFalse(self.receive(1.21, 5, KEY))
        self.assertEqual(self.queue.qsize(), 1)
        self.assertEqual(self.queue.get()[1].data, KEY)

    def test_gap_fill_emits_all_contiguous_frames_before_next_idle_refresh(self):
        self.receive(0, 100, KEY)
        self.receive(.034, 102, DELTA)
        self.receive(.035, 104, b"end", stamp=103)
        self.receive(.036, 103, DELTA, False)
        self.receive(.039, 101, DELTA)
        self.assertEqual(self.queue.qsize(), 4)
        frames = [self.queue.get()[1] for _ in range(4)]
        self.assertEqual([frame.timestamp for frame in frames], [100, 101, 102, 103])
        self.assertEqual(frames[-1].data, DELTA + b"end")
        self.assertFalse(self.receive(.514, 105, DELTA))
        self.assertEqual(self.queue.get()[1].timestamp, 105)

    def test_partial_gap_fill_keeps_deadline_for_the_remaining_hole(self):
        self.receive(0, 100, KEY)
        self.receive(.01, 102, DELTA)
        self.receive(.02, 104, DELTA)
        self.receive(.03, 101, DELTA)
        self.assertEqual(self.queue.qsize(), 3)
        self.assertTrue(self.receive(.08, 105, DELTA))
        self.assertTrue(self.buffer.waiting_for_key)

    def test_natural_keyframe_avoids_an_extra_request(self):
        self.receive(0, 0, KEY)
        self.assertFalse(self.receive(.045, 1, DELTA))
        self.assertFalse(self.receive(.055, 2, KEY))
        self.assertEqual(self.queue.qsize(), 1)
        self.assertEqual(self.queue.get()[1].timestamp, 2)
        self.assertFalse(self.receive(.800, 3, DELTA))

    def test_responsive_encoder_can_recover_again_without_a_request_storm(self):
        self.receive(0, 20, KEY)
        self.assertTrue(self.receive(.11, 21, DELTA))
        self.assertFalse(self.receive(.12, 22, KEY))
        self.assertFalse(self.receive(.24, 23, DELTA))
        self.assertTrue(self.receive(.48, 24, DELTA))
        self.assertFalse(self.receive(.49, 25, KEY))
        self.assertEqual(self.queue.qsize(), 1)
        self.assertEqual(self.queue.get()[1].timestamp, 25)

    def test_full_ring_is_not_a_completed_keyframe(self):
        self.receive(0, 0, KEY)
        for n in range(1, self.buffer.capacity + 1):
            self.assertFalse(self.receive(.12, n, KEY if n == 1 else b"x", False, 12))
        self.assertEqual(self.queue.qsize(), 1)
        self.assertEqual(self.queue.get()[1].timestamp, 0)

    def test_shutdown_discards_pending_but_keeps_stop_signal(self):
        queue = DecodeQueue()
        started, resume = Event(), Event()
        received = []

        def decode():
            received.append(queue.get())
            started.set()
            resume.wait(2)
            received.append(queue.get())

        worker = Thread(target=decode, daemon=True)
        worker.start()
        try:
            queue.put("in flight")
            self.assertTrue(started.wait(2))
            for n in range(364):
                queue.put(n)
            queue.put(None)
            queue.put("late")
        finally:
            resume.set()
            worker.join(2)
        self.assertFalse(worker.is_alive())
        self.assertEqual(received, ["in flight", None])
        self.assertEqual(queue.qsize(), 0)


class IceReadTests(unittest.IsolatedAsyncioTestCase):
    async def test_burst_preserves_callback_order_and_defers_errors(self):
        events = []
        future = asyncio.get_running_loop().create_future()
        future.set_result((b"first", ("127.0.0.1", 1)))
        sock = Mock()
        error = OSError("receive failed")
        sock.recvfrom.side_effect = [(b"", 2), (b"second", 3), (b"third", 4), error]
        protocol = SimpleNamespace(datagram_received=lambda b, addr: events.append((b, addr)),
                                   error_received=events.append)
        tr = SimpleNamespace(_read_fut=future, _sock=sock, max_size=65536, is_closing=lambda: False,
                             get_protocol=lambda: protocol, _loop_reading=lambda done: events.append(done.result()))
        tr._loop_reading = IceReadBurst(tr)
        tr._loop_reading(future)
        self.assertEqual(events, [future.result(), (b"second", 3), (b"third", 4), error])

    async def test_late_or_cancelled_read_never_takes_the_next_datagram(self):
        loop = asyncio.get_running_loop()
        current, stale = loop.create_future(), loop.create_future()
        stale.set_result((b"late", 1))
        original = Mock()
        tr = SimpleNamespace(_read_fut=current, _sock=Mock(), max_size=65536, is_closing=lambda: False,
                             get_protocol=lambda: None, _loop_reading=original)
        tr._loop_reading = IceReadBurst(tr)
        tr._loop_reading(stale)
        current.cancel()
        tr._loop_reading(current)
        tr._sock.recvfrom.assert_not_called()
        self.assertEqual([item.args[0] for item in original.call_args_list], [stale, current])

    async def test_packet_callback_error_does_not_lose_the_rest_of_the_burst(self):
        loop = asyncio.get_running_loop()
        current = loop.create_future()
        current.set_result((b"first", 1))
        failure = ValueError("invalid packet")
        protocol = Mock()
        protocol.datagram_received.side_effect = [failure, None]
        sock = Mock()
        sock.recvfrom.side_effect = [(b"bad", 2), (b"next", 3), BlockingIOError()]
        tr = SimpleNamespace(_read_fut=current, _sock=sock, max_size=65536, is_closing=lambda: False,
                             get_protocol=lambda: protocol, _loop_reading=Mock())
        tr._loop_reading = IceReadBurst(tr)
        with patch.object(loop, "call_exception_handler") as report:
            tr._loop_reading(current)
            self.assertIs(report.call_args.args[0]["exception"], failure)
        protocol.datagram_received.assert_called_with(b"next", 3)

    async def test_burst_is_bounded_and_does_not_cross_protocols(self):
        events = []
        future = asyncio.get_running_loop().create_future()
        future.set_result((b"first", 1))
        sock = Mock()
        sock.recvfrom.return_value = (b"more", 2)
        protocol = Mock()
        tr = SimpleNamespace(_read_fut=future, _sock=sock, max_size=65536, is_closing=lambda: False,
                             get_protocol=lambda: protocol, _loop_reading=lambda done: events.append(done))
        tr._loop_reading = IceReadBurst(tr)
        tr._loop_reading(future)
        self.assertEqual(sock.recvfrom.call_count, 9)
        self.assertEqual(protocol.datagram_received.call_count, 9)
        replacement = Mock()

        def change_protocol(*_):
            tr.get_protocol = lambda: replacement

        protocol.datagram_received.side_effect = change_protocol
        tr._loop_reading(future)
        self.assertEqual(events, [future, future])
        self.assertEqual(protocol.datagram_received.call_count, 10)
        replacement.datagram_received.assert_not_called()


@unittest.skipUnless(os.name == "nt" and sys.version_info[:2] == (3, 13), "Viewer Proactor runtime")
class WindowsReadTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.loop = asyncio.get_running_loop()
        self.sender = self.enterContext(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
        self.sender.bind(("127.0.0.1", 0))

    async def endpoint(self, close_at=None):
        received, closed = [], []
        done = asyncio.Event()

        class Sink(asyncio.DatagramProtocol):
            def datagram_received(self, data, addr):
                received.append((data, addr))
                if len(received) == close_at:
                    transport.close()
                if data == b"end":
                    done.set()

            def connection_lost(self, exc):
                closed.append(exc)
                done.set()

        transport, _ = await self.loop.create_datagram_endpoint(Sink, local_addr=("127.0.0.1", 0))
        self.addCleanup(transport.abort)
        return transport, received, closed, done

    async def test_two_peers_and_udp_boundaries(self):
        active, received, _, done = await self.endpoint()
        other, separate, _, other_done = await self.endpoint()
        untouched = other._loop_reading, other.max_size
        initial = active._loop_reading, active.max_size
        IceReadBurst.enable(active)
        reader = active._loop_reading
        self.assertIsInstance(reader, IceReadBurst)
        self.assertEqual(active.max_size, 65536)
        IceReadBurst.enable(active)
        self.assertIs(active._loop_reading, reader)
        self.assertEqual(untouched, (other._loop_reading, other.max_size))
        # Match offer(): the default Windows 64 KiB socket queue cannot
        # hold the largest IPv4 datagram and a second burst at once.
        active.get_extra_info("socket").setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 * 1024 * 1024)
        addr = active.get_extra_info("sockname")
        data = [b"first", b"", b"x" * 65507, *(bytes([i]) for i in range(31)), b"end"]
        for item in data:
            self.sender.sendto(item, addr)
        self.sender.sendto(b"end", other.get_extra_info("sockname"))
        await asyncio.wait_for(asyncio.gather(done.wait(), other_done.wait()), 4)
        self.assertEqual(received, [(b, self.sender.getsockname()) for b in data if b])
        self.assertEqual(separate, [(b"end", self.sender.getsockname())])
        another = self.enterContext(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
        another.bind(("127.0.0.1", 0))
        for n in (1, 10, 11):
            received.clear()
            done.clear()
            expected = []
            for i in range(n):
                source = self.sender if i % 2 else another
                message = bytes([i]) if i < n - 1 else b"end"
                source.sendto(message, addr)
                expected.append((message, source.getsockname()))
            await asyncio.wait_for(done.wait(), 4)
            self.assertEqual(received, expected)
        reader.detach()
        self.assertEqual(initial, (active._loop_reading, active.max_size))

    async def test_close_on_first_or_later_packet_stops_delivery(self):
        for n in (2, 5):
            tr, received, closed, done = await self.endpoint(close_at=n)
            IceReadBurst.enable(tr)
            # The pending read predates enable(). Its successor starts the burst.
            for i in range(31):
                self.sender.sendto(bytes([i]), tr.get_extra_info("sockname"))
            await asyncio.wait_for(done.wait(), 4)
            self.assertEqual([p for p, _ in received], [bytes([i]) for i in range(n)])
            self.assertEqual(closed, [None])


class PeerTests(unittest.IsolatedAsyncioTestCase):
    async def test_aiortc_gap_fill_maps_each_picture_across_timestamp_wrap(self):
        peer = RTCPeerConnection(RTCConfiguration(iceServers=[]))
        try:
            receiver = peer.addTransceiver("video", direction="recvonly").receiver
            buffer = DesktopBuffer()
            with patch("aioice.ice.get_host_addresses", return_value=["127.0.0.1"]):
                await offer(peer, 60, buffer)
            codec = RTCRtpCodecParameters(mimeType="video/H264", clockRate=90000, payloadType=96)
            # Keep the real depacketizer and timestamp mapper, but consume the
            # decoder queue here so the test never has to race a decoder thread.
            with (patch.object(receiver, "_RTCRtpReceiver__decoder_thread", True),
                  patch.object(receiver, "_RTCRtpReceiver__codecs", {96: codec})):
                for index in (0, 2, 1, 3):
                    packet = RtpPacket(payload_type=96, sequence_number=(65534 + index) & 65535,
                                       timestamp=((index - 2) * 1500) & 0xffffffff, marker=1, payload=DELTA[4:])
                    await receiver._handle_rtp_packet(packet, arrival_time_ms=100)
                    if index == 1:
                        self.assertEqual(buffer.decode_queue.qsize(), 3)
                self.assertEqual(buffer.decode_queue.qsize(), 4)
                self.assertEqual([buffer.decode_queue.get()[1].timestamp for _ in range(4)], [0, 1500, 3000, 4500])
        finally:
            await close_video(peer)

    async def test_queue_is_bound_before_decoder_start(self):
        peer = RTCPeerConnection(RTCConfiguration(iceServers=[]))
        try:
            receiver = peer.addTransceiver("video", direction="recvonly").receiver
            buffer = DesktopBuffer()
            with patch("aioice.ice.get_host_addresses", return_value=["127.0.0.1"]):
                await offer(peer, 144, buffer)
            self.assertIs(receiver._RTCRtpReceiver__decoder_queue, buffer.decode_queue)
            self.assertIsNone(receiver._RTCRtpReceiver__decoder_thread)
            if os.name == "nt" and sys.version_info[:2] == (3, 13):
                active, = ice_datagrams(receiver)
                self.assertIsInstance(active._loop_reading, IceReadBurst)
        finally:
            await close_video(peer)

    @unittest.skipUnless(os.name == "nt", "Windows UDP completion ordering")
    async def test_last_write_during_close_on_two_interfaces(self):
        loop = asyncio.get_running_loop()
        connection = Connection(ice_controlling=True)
        transports = []
        protocols = []
        sink = self.enterContext(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
        sink.bind(("127.0.0.1", 0))
        try:
            for _ in range(3):
                transport, protocol = await loop.create_datagram_endpoint(
                    lambda: StunProtocol(connection), local_addr=("127.0.0.1", 0))
                IceReadBurst.enable(transport)
                transports.append(transport)
                protocols.append(protocol)
            connection._protocols = protocols
            ice = SimpleNamespace(_connection=connection)
            stream = SimpleNamespace(receiver=SimpleNamespace(transport=SimpleNamespace(transport=ice)))

            async def close():
                for protocol in protocols[:2]:
                    protocol.transport.sendto(b"q", sink.getsockname())
                    await protocol.close()

            peer = SimpleNamespace(getTransceivers=lambda: [stream], close=close)
            await asyncio.wait_for(close_video(peer), 4)
            self.assertTrue(all(t.is_closing() for t in transports[:2]))
            self.assertFalse(transports[2].is_closing())
            self.assertTrue(all(not isinstance(tr._loop_reading, IceReadBurst) for tr in transports))
        finally:
            for transport in transports:
                transport.abort()
            await asyncio.sleep(0)


if __name__ == "__main__":
    unittest.main()
