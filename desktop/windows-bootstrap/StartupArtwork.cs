using System.ComponentModel;
using System.Runtime.InteropServices;

namespace RabiRoute.WindowsBootstrap;

/** Draws the startup artwork into a single off-screen Win32 surface. */
internal sealed class StartupArtwork : IDisposable
{
    internal const int Width = 600, Height = 360;
    private const int LogoSize = 194, LogoInset = 10, LogoX = (Width - LogoSize) / 2, LogoY = 36;
    private const int SampleSize = LogoSize * 2, GlowRadius = 7;
    private readonly int[] _background = new int[Width * Height];
    private readonly int[] _pixels = new int[Width * Height];
    private readonly byte[] _mask = new byte[LogoSize * LogoSize];
    private readonly byte[] _contour = new byte[LogoSize * LogoSize];
    private readonly byte[] _halo = new byte[LogoSize * LogoSize];
    private readonly byte[] _horizontalBlur = new byte[LogoSize * LogoSize];
    private readonly uint[] _iconColors = new uint[LogoSize * LogoSize];
    private readonly int[] _blackSample = new int[Width * SampleSize];
    private readonly int[] _whiteSample = new int[Width * SampleSize];
    private readonly IntPtr _bitmap, _previousBitmap, _bits;
    private IntPtr _sampledIcon;
    private StartupTheme? _theme;
    private bool _lightPalette;

    internal IntPtr Dc { get; }

    internal StartupArtwork()
    {
        Dc = CreateCompatibleDC(IntPtr.Zero);
        if (Dc == IntPtr.Zero) throw new Win32Exception("Could not create the startup drawing context.");
        var info = new BitmapInfo { Size = 40, Width = Width, Height = -Math.Max(Height, SampleSize), Planes = 1, BitCount = 32 };
        _bitmap = CreateDIBSection(Dc, ref info, 0, out _bits, IntPtr.Zero, 0);
        if (_bitmap == IntPtr.Zero)
        {
            DeleteDC(Dc);
            throw new Win32Exception("Could not create the startup drawing surface.");
        }
        _previousBitmap = SelectObject(Dc, _bitmap);
    }

    internal static IntPtr LoadBrandIcon()
    {
        using var stream = typeof(StartupArtwork).Assembly.GetManifestResourceStream("RabiRoute.StartupLogo.ico")!;
        using var directory = new BinaryReader(stream);
        stream.Position = 4;
        var entries = directory.ReadUInt16();
        var widest = 0;
        uint length = 0, offset = 0;
        for (var entry = 0; entry < entries; entry++)
        {
            var width = directory.ReadByte();
            stream.Position += 7;
            var imageLength = directory.ReadUInt32();
            var imageOffset = directory.ReadUInt32();
            var size = width == 0 ? 256 : width;
            if (size <= widest) continue;
            widest = size;
            length = imageLength;
            offset = imageOffset;
        }
        stream.Position = offset;
        return CreateIconFromResourceEx(directory.ReadBytes((int)length), length, true, 0x00030000, widest, widest, 0);
    }

    internal void Render(StartupTheme theme, IntPtr icon, double fill, double beam, bool error, bool customLogo)
    {
        if (_theme != theme)
        {
            DrawBackground(theme);
            _theme = theme;
            _sampledIcon = IntPtr.Zero;
        }
        if (_sampledIcon != icon) SampleIcon(icon);
        Array.Copy(_background, _pixels, _pixels.Length);
        var accent = _lightPalette ? Blend(theme.Accent, 0x076375, 0.36) : theme.Accent;
        if (icon != IntPtr.Zero) LightLogo(error ? 0xf97783u : accent, fill, beam, customLogo && !error);

        // Flush batched GDI work before writing into the surface from managed memory.
        GdiFlush();
        Marshal.Copy(_pixels, 0, _bits, _pixels.Length);
    }

    private void DrawBackground(StartupTheme theme)
    {
        _lightPalette = ((theme.Background >> 8) & 255) > 145;
        var deep = Blend(theme.Background, _lightPalette ? 0x9eafc8u : 0x020915u, _lightPalette ? 0.27 : 0.50);
        var glow = Blend(theme.Background, theme.Accent, 0.19);
        var grid = Blend(theme.Background, theme.Accent, 0.24);
        for (var y = 0; y < Height; y++)
        {
            for (var x = 0; x < Width; x++)
            {
                var dx = (x - Width / 2d) / 305;
                var dy = (y - 133d) / 222;
                var falloff = Math.Max(0, 1 - dx * dx - dy * dy);
                var color = Blend(deep, glow, falloff * falloff);
                var gridLine = (x - Width / 2) % 28 == 0 || (y - 133) % 28 == 0;
                if (gridLine) color = Blend(color, grid, 0.24 * falloff);
                _background[y * Width + x] = (int)color;
            }
        }

        // Thin conductor traces visually lead into the logo, leaving the name and status clear.
        var trace = Blend(deep, theme.Accent, 0.37);
        DrawTrace(trace, [(46, 87), (121, 87), (144, 110), (186, 110)]);
        DrawTrace(trace, [(65, 173), (103, 173), (129, 147), (177, 147)]);
        DrawTrace(trace, [(554, 105), (497, 105), (475, 127), (422, 127)]);
        DrawTrace(trace, [(534, 186), (490, 186), (465, 161), (419, 161)]);
    }

    private void DrawTrace(uint color, (int X, int Y)[] points)
    {
        for (var i = 1; i < points.Length; i++)
        {
            var (x, y) = points[i - 1];
            var (endX, endY) = points[i];
            while (x != endX || y != endY)
            {
                _background[y * Width + x] = (int)color;
                x += Math.Sign(endX - x);
                y += Math.Sign(endY - y);
            }
        }
        foreach (var (x, y) in new[] { points[0], points[^1] })
            for (var row = -2; row <= 2; row++)
                for (var column = -2; column <= 2; column++)
                    if (row * row + column * column <= 5)
                        _background[(y + row) * Width + x + column] = (int)color;
    }

    private void SampleIcon(IntPtr icon)
    {
        _sampledIcon = icon;
        if (icon == IntPtr.Zero) return;
        Sample(0x00000042, _blackSample);
        Sample(0x00FF0062, _whiteSample);
        for (var y = 0; y < LogoSize; y++)
            for (var x = 0; x < LogoSize; x++)
            {
                var index = (2 * y * Width) + (2 * x);
                var green = SampleChannel(_blackSample, index, 8);
                var alpha = Math.Clamp(255 - SampleChannel(_whiteSample, index, 8) + green, 0, 255);
                var pixel = y * LogoSize + x;
                _mask[pixel] = (byte)alpha;
                if (alpha > 0)
                {
                    uint Unpremultiply(int value) => (uint)Math.Min(255, value * 255 / alpha);
                    _iconColors[pixel] = Unpremultiply(SampleChannel(_blackSample, index, 16)) << 16
                        | Unpremultiply(green) << 8 | Unpremultiply(SampleChannel(_blackSample, index, 0));
                }
            }

        for (var y = 0; y < LogoSize; y++)
            for (var x = 0; x < LogoSize; x++)
            {
                var index = y * LogoSize + x;
                var nearby = Math.Max(Math.Max(Alpha(x - 2, y), Alpha(x + 2, y)),
                    Math.Max(Alpha(x, y - 2), Alpha(x, y + 2)));
                _contour[index] = (byte)Math.Max(0, nearby - _mask[index]);
            }

        BlurContour();
        int Alpha(int x, int y) => x >= 0 && x < LogoSize && y >= 0 && y < LogoSize ? _mask[y * LogoSize + x] : 0;
        void Sample(uint operation, int[] sample)
        {
            PatBlt(Dc, 0, 0, SampleSize, SampleSize, operation);
            var extent = 2 * (LogoSize - 2 * LogoInset);
            DrawIconEx(Dc, 2 * LogoInset, 2 * LogoInset, icon, extent, extent, 0, IntPtr.Zero, 3);
            GdiFlush();
            Marshal.Copy(_bits, sample, 0, sample.Length);
        }
    }

    private static int SampleChannel(int[] sample, int index, int shift)
    {
        int Channel(int offset) => (sample[index + offset] >> shift) & 255;
        return (Channel(0) + Channel(1) + Channel(Width) + Channel(Width + 1) + 2) / 4;
    }

    private void BlurContour()
    {
        for (var y = 0; y < LogoSize; y++)
            for (var x = 0; x < LogoSize; x++)
            {
                var sum = 0;
                for (var offset = -GlowRadius; offset <= GlowRadius; offset++)
                    if (x + offset >= 0 && x + offset < LogoSize) sum += _contour[y * LogoSize + x + offset];
                _horizontalBlur[y * LogoSize + x] = (byte)(sum / (2 * GlowRadius + 1));
            }
        for (var y = 0; y < LogoSize; y++)
            for (var x = 0; x < LogoSize; x++)
            {
                var sum = 0;
                for (var offset = -GlowRadius; offset <= GlowRadius; offset++)
                    if (y + offset >= 0 && y + offset < LogoSize) sum += _horizontalBlur[(y + offset) * LogoSize + x];
                _halo[y * LogoSize + x] = (byte)(sum / (2 * GlowRadius + 1));
            }
    }

    private void LightLogo(uint accent, double fill, double beam, bool customLogo)
    {
        for (var y = 0; y < LogoSize; y++)
        {
            for (var x = 0; x < LogoSize; x++)
            {
                var index = y * LogoSize + x;
                var opacity = _mask[index] / 255d;
                var outline = _contour[index] / 255d;
                var halo = _halo[index] / 255d;
                if (opacity == 0 && outline == 0 && halo == 0) continue;

                // The light front follows the silhouette from the lower left to the upper right.
                var position = (x * 0.61 + (LogoSize - 1 - y) * 0.39 - LogoInset) / (LogoSize - 2 * LogoInset - 1);
                var distance = fill - position;
                var illuminated = Math.Clamp((distance + 0.012) * 55, 0, 1);
                var flare = Math.Max(0, 1 - Math.Abs(distance) * 12) * beam;
                var highlight = _lightPalette ? 0x9ee8ecu : 0xe0ffffu;
                var material = Blend(accent, highlight, Math.Clamp(0.13 + position * 0.38 + flare, 0, 1));
                if (customLogo && opacity > 0) material = Blend(material, _iconColors[index], 0.80 - 0.35 * flare);
                var strength = (0.17 + illuminated * 0.78) * opacity
                    + (0.30 + flare * 0.60) * outline + (0.35 + illuminated * 0.85 + flare * 2.4) * halo;
                var pixel = (LogoY + y) * Width + LogoX + x;
                _pixels[pixel] = (int)Blend((uint)_pixels[pixel], material, Math.Min(1, strength));
            }
        }
    }

    internal static uint Blend(uint from, uint to, double weight)
    {
        uint Channel(int shift)
        {
            var start = (from >> shift) & 255;
            var end = (to >> shift) & 255;
            return (uint)(start + ((double)end - start) * weight) << shift;
        }
        return Channel(16) | Channel(8) | Channel(0);
    }

    public void Dispose()
    {
        SelectObject(Dc, _previousBitmap);
        DeleteObject(_bitmap);
        DeleteDC(Dc);
    }

    [StructLayout(LayoutKind.Sequential)] private struct BitmapInfo
    {
        internal uint Size;
        internal int Width, Height;
        internal ushort Planes, BitCount;
        internal uint Compression, ImageSize;
        internal int XResolution, YResolution;
        internal uint Colors, ImportantColors;
    }
    [DllImport("user32.dll")] private static extern IntPtr CreateIconFromResourceEx(byte[] data, uint bytes, bool icon, uint version, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern bool DrawIconEx(IntPtr dc, int x, int y, IntPtr icon, int width, int height, uint step, IntPtr brush, uint flags);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(IntPtr dc, ref BitmapInfo info, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr value);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr value);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern bool PatBlt(IntPtr dc, int x, int y, int width, int height, uint operation);
    [DllImport("gdi32.dll")] private static extern bool GdiFlush();
}
