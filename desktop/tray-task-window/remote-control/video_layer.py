"""Windows D3D11 presentation for planar H.264 frames in the desktop widget."""
import struct
from pathlib import Path

from PySide6.QtCore import Qt, QSize, QTimer, QByteArray
from PySide6.QtGui import (QImage, QColor, QRhi, QRhiBuffer, QRhiDepthStencilClearValue, QRhiSampler,
                           QRhiShaderResourceBinding as Binding, QRhiShaderStage as Stage, QRhiTexture,
                           QRhiViewport, QShader)
from PySide6.QtWidgets import QRhiWidget


def matrix(frame):
    # Match the negotiated YUV coefficients and quantization range.
    kr, kb = (.2126, .0722) if frame.colorspace == 1 else (.299, .114)
    kg = 1. - kr - kb
    full = frame.color_range == 2
    y, c, bias = (1., 1., 0.) if full else (255./219., 255./224., -16./219.)
    r, b = 2. * (1. - kr) * c, 2. * (1. - kb) * c
    def row(u, v):
        return y, u, v, bias - (u + v) * 128./255.
    return struct.pack("<12f", *row(0., r), *row(-kb * b / kg, -kr * r / kg), *row(b, 0.))


class VideoLayer(QRhiWidget):
    def __init__(self, surface):
        self.resources = []
        self.surface = surface
        self.frame = self.last = None
        self.failed = False
        self.started = False
        self.fmt = None
        self.shaders = [Stage(kind, QShader.fromSerialized(Path(__file__).with_name(f"video.{ext}.qsb").read_bytes()))
                        for ext, kind in (("vert", Stage.Type.Vertex), ("frag", Stage.Type.Fragment))]
        super().__init__(surface)
        self.setApi(self.Api.Direct3D11)
        self.setAttribute(Qt.WA_TransparentForMouseEvents)
        self.setFocusPolicy(Qt.NoFocus)
        self.renderFailed.connect(self.fallback)
        self.hide()

    def fallback(self):
        if not self.failed:
            self.failed = True
            self.hide()
            self.surface.update()

    def present(self, frame):
        if self.failed or not self.surface.isVisible() or frame.format.name != "yuv420p":
            return False
        self.frame = frame
        if not self.started:
            self.started = True
            QTimer.singleShot(1500, self, self.check_first_frame)
        if self.isHidden():
            self.setGeometry(self.surface.rect())
            self.show()
        self.update()
        return True

    def check_first_frame(self):
        if self.isVisible() and self.last is None:
            self.fallback()

    def releaseResources(self):
        for item in reversed(self.resources):
            item.destroy()
        self.resources.clear()
        self.last = self.fmt = None

    def prepare(self, frame):
        self.releaseResources()
        rhi = self.rhi()
        if rhi.backend() != QRhi.Implementation.D3D11:
            raise RuntimeError("D3D11 unavailable")

        def create(obj):
            self.resources.append(obj)
            if not obj.create():
                raise RuntimeError("D3D11 resource allocation failed")
            return obj

        self.planes = [create(rhi.newTexture(QRhiTexture.Format.R8, QSize(p.width, p.height))) for p in frame.planes]
        linear, clamp = QRhiSampler.Filter.Linear, QRhiSampler.AddressMode.ClampToEdge
        sampler = create(rhi.newSampler(linear, linear, QRhiSampler.Filter.None_, clamp, clamp))
        self.colors = create(rhi.newBuffer(QRhiBuffer.Type.Dynamic, QRhiBuffer.UsageFlag.UniformBuffer, 48))
        bindings = rhi.newShaderResourceBindings()
        frag = Binding.StageFlag.FragmentStage
        bindings.setBindings([Binding.sampledTexture(i, frag, p, sampler) for i, p in enumerate(self.planes)]
                             + [Binding.uniformBuffer(3, frag, self.colors)])
        self.bindings = create(bindings)
        pipeline = rhi.newGraphicsPipeline()
        pipeline.setShaderStages(self.shaders)
        pipeline.setShaderResourceBindings(bindings)
        pipeline.setRenderPassDescriptor(self.renderTarget().renderPassDescriptor())
        self.pipeline = create(pipeline)
        self.fmt = frame.width, frame.height

    def render(self, cb):
        frame = self.frame
        if frame is None or self.failed:
            return
        try:
            if self.fmt != (frame.width, frame.height):
                self.prepare(frame)
            target = self.renderTarget()
            size = target.pixelSize()
            updates = None
            if self.last is not frame:
                updates = self.rhi().nextResourceUpdateBatch()
                updates.updateDynamicBuffer(self.colors, 0, QByteArray(matrix(frame)))
                # The AV frame owns the pitched buffers through submission. The
                # image wrappers describe the planes without packing them to RGB.
                for texture, plane in zip(self.planes, frame.planes):
                    image = QImage(plane, plane.width, plane.height, plane.line_size, QImage.Format_Grayscale8)
                    updates.uploadTexture(texture, image)
            box = QSize(frame.width, frame.height).scaled(size, Qt.KeepAspectRatio)
            cb.beginPass(target, QColor(Qt.black), QRhiDepthStencilClearValue(1., 0), updates)
            cb.setGraphicsPipeline(self.pipeline)
            cb.setViewport(QRhiViewport((size.width()-box.width())//2, (size.height()-box.height())//2,
                                        box.width(), box.height()))
            cb.setShaderResources(self.bindings)
            cb.draw(3)
            cb.endPass()
            if self.last is not frame:
                self.surface.paints += 1
                self.last = frame
        except (RuntimeError, ValueError, TypeError, BufferError):
            QTimer.singleShot(0, self, self.fallback)
