"""Isolated video backlog and shutdown checks. UDP stays on loopback."""
import asyncio
import os
import socket
import unittest
from threading import Event, Thread
from types import SimpleNamespace
from unittest.mock import patch

from aioice.ice import Connection, StunProtocol
from aiortc import RTCConfiguration, RTCPeerConnection
from aiortc.rtp import RtpPacket

from session import DecodeQueue, DesktopBuffer, close_video, independent_picture, offer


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


class PeerTests(unittest.IsolatedAsyncioTestCase):
    async def test_queue_is_bound_before_decoder_start(self):
        peer = RTCPeerConnection(RTCConfiguration(iceServers=[]))
        try:
            receiver = peer.addTransceiver("video", direction="recvonly").receiver
            buffer = DesktopBuffer()
            with patch("aioice.ice.get_host_addresses", return_value=["127.0.0.1"]):
                await offer(peer, 144, buffer)
            self.assertIs(receiver._RTCRtpReceiver__decoder_queue, buffer.decode_queue)
            self.assertIsNone(receiver._RTCRtpReceiver__decoder_thread)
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
        finally:
            for transport in transports:
                transport.abort()
            await asyncio.sleep(0)


if __name__ == "__main__":
    unittest.main()
