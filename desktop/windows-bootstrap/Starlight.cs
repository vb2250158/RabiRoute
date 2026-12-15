using System.Globalization;
using System.Text.Json;

namespace RabiRoute.WindowsBootstrap;

/// <summary>The launcher and Qt viewer share one drawing in logo-centred coordinates.</summary>
internal sealed class Starlight
{
    internal const int CenterX = StartupArtwork.Width / 2, CenterY = 126;
    private const int Width = StartupArtwork.Width, Height = StartupArtwork.Height;
    private readonly double[][] _lights, _rings, _stars;
    private readonly double[] _orbit;
    private readonly double _period;
    private readonly uint[] _dark, _day;
    private readonly uint[] _ink = new uint[5];
    private string _motion = "orbit";
    private int[] _canvas = [];
    internal bool Light { get; private set; }
    internal uint Accent => _ink[1];

    internal Starlight()
    {
        using var stream = typeof(Starlight).Assembly.GetManifestResourceStream("RabiRoute.Starlight.json")!;
        using var document = JsonDocument.Parse(stream);
        var root = document.RootElement;
        double[] Values(JsonElement item) => item.EnumerateArray().Select(n => n.GetDouble()).ToArray();
        double[][] Shapes(string name) => root.GetProperty(name).EnumerateArray().Select(Values).ToArray();
        uint[] Palette(string name) => new[] { "space", "cyan", "nebula", "spark", "warm" }
            .Select(key => uint.Parse(root.GetProperty(name).GetProperty(key).GetString()!.AsSpan(1),
                NumberStyles.HexNumber, CultureInfo.InvariantCulture)).ToArray();
        _dark = Palette("dark");
        _day = Palette("light");
        _lights = Shapes("lights");
        _rings = Shapes("rings");
        _stars = Shapes("stars");
        _orbit = Values(root.GetProperty("orbit"));
        _period = root.GetProperty("period").GetDouble();
    }

    internal void Background(int[] target, StartupTheme theme)
    {
        _canvas = target;
        _motion = theme.Motion;
        var rgb = theme.Background;
        Light = (rgb >> 16) * 299 + ((rgb >> 8) & 255) * 587 + (rgb & 255) * 114 > 143000;
        var palette = Light ? _day : _dark;
        _ink[0] = StartupArtwork.Blend(theme.Background, palette[0], Light ? .44 : .68);
        _ink[1] = StartupArtwork.Blend(theme.Accent, palette[1], Light ? .62 : .30);
        _ink[2] = StartupArtwork.Blend(palette[2], theme.Accent, .10);
        _ink[3] = StartupArtwork.Blend(palette[3], theme.Foreground, .18);
        _ink[4] = palette[4];
        Array.Fill(target, (int)_ink[0]);
        foreach (var g in _lights)
            Glow(g[0], g[1], g[2], g[3], _ink[(int)g[4]], g[5] * (Light ? .71 : 1));

        // Generate only on theme changes. Keep the title and status area quiet.
        uint seed = 713;
        double Next() => (seed = unchecked(seed * 1664525 + 1013904223)) / 4294967296d;
        for (var i = 0; i < 720; ++i)
        {
            double x = Next() * 864 - 432, y = Next() * 435 - 191;
            double intensity = Next(), hue = Next();
            if (x * x + y * y < 5200) continue;
            var quiet = Math.Clamp(Math.Max((Math.Abs(x) - 105) / 85,
                Math.Max((119 - y) / 29, (y - 178) / 46)), 0, 1);
            var color = _ink[hue < .18 ? 1 : hue < .4 ? 2 : 3];
            if (intensity > .91 && quiet > .45) Spark(x, y, 2.1, color, .46 * quiet);
            Point(x, y, color, (.13 + .87 * intensity * intensity) * quiet);
        }
        if (_motion == "breathe")
        {
            Glow(0, 0, 106, 106, _ink[1], .18);
            return;
        }
        if (_motion == "aurora") return;
        foreach (var ring in _rings)
            Arc(ring, ring[3], ring[4], ring[5], _ink[(int)ring[6]], ring[7], false);

        // Foreshortened flecks in a narrow band, further apart near the viewer.
        for (var i = 0; i < 360; i++)
        {
            var a = Next() * Math.Tau;
            var scatter = (Next() + Next() - 1) * 21;
            var (x, y) = Orbit(_orbit, a, scatter);
            var strength = Next();
            Point(x, y, _ink[i % 4 == 0 ? 3 : 1], Fade(x, y) * strength * .82);
        }
    }

    internal void Paint(int[] pixels, double milliseconds, bool travel, bool still)
    {
        _canvas = pixels;
        var phase = still ? 0 : milliseconds % _period / _period;
        foreach (var s in _stars)
        {
            var shimmer = still ? .8 : .75 + .25 * Math.Cos(Math.Tau * (s[4] + phase * 2));
            Spark(s[0], s[1], s[2] * shimmer, _ink[(int)s[3]], shimmer);
        }
        if (_motion == "aurora")
        {
            Aurora(phase, 0, _ink[1]);
            Aurora(phase, 1, _ink[2]);
            return;
        }
        if (_motion == "breathe")
        {
            var strength = still ? .5 : .5 - .5 * Math.Cos(phase * Math.Tau * 2);
            Glow(0, 0, 139 + 27 * strength, 139 + 27 * strength, _ink[1], .09 + .32 * strength);
            return;
        }
        // The static star field retains the two bright points on the orbit.
        for (var i = 0; i < 2; ++i)
        {
            var degrees = 4 + 180 * i + (travel && !still ? phase * 360 : 0);
            var (x, y) = Orbit(_orbit, degrees * Math.PI / 180);
            var color = _ink[i == 0 ? 3 : 1];
            var opacity = Fade(x, y);
            if (travel && !still) Arc(_orbit, degrees - 52, 52, 1.05, color, 1, true);
            if (opacity < .01) continue;
            Spark(x, y, (i == 0 ? 9 : 5.5) * (.68 + opacity * .32), color, opacity);
        }
    }

    private void Aurora(double phase, int band, uint color)
    {
        var time = Math.Tau * phase * (band == 0 ? 1 : -1);
        for (var x = -CenterX; x < Width - CenterX; x++)
        {
            var crest = (band == 0 ? 10 : -14) - x * .11 + 29 * Math.Sin(x / 72d + time + 2 * band)
                + 9 * Math.Sin(x / 34d - time);
            var power = Math.Min(1, Math.Abs(x) / 104d) * (.70 + .30 * Math.Cos(x / 84d + time));
            for (var row = -51; row <= 18; row++)
            {
                var falloff = 1 - Math.Abs(row) / (row < 0 ? 52d : 19d);
                Point(x, crest + row, color, (.32 * falloff * falloff + (row == 0 ? .28 : 0)) * power);
            }
        }
    }

    private static (double X, double Y) Orbit(double[] path, double radians, double spread = 0)
    {
        var (s, c) = Math.SinCos(path[2] * Math.PI / 180);
        var (v, u) = Math.SinCos(radians);
        var x = (path[0] + spread) * u;
        var y = (path[1] + spread) * v;
        return (x * c - y * s, x * s + y * c);
    }

    private static double Fade(double x, double y) =>
        Math.Clamp((x * x + y * y - 3800) / 2260, 0, 1);

    private void Arc(double[] path, double start, double sweep, double weight, uint ink, double alpha, bool trail)
    {
        var steps = (int)Math.Ceiling(path[0] * sweep * Math.PI / 110);
        var prev = Orbit(path, start * Math.PI / 180);
        for (var i = 1; i <= steps; i++)
        {
            var t = (double)i / steps;
            var (x, y) = Orbit(path, (start + sweep * t) * Math.PI / 180);
            var ds = Math.Sqrt((x - prev.X) * (x - prev.X) + (y - prev.Y) * (y - prev.Y));
            var opacity = (trail ? t * t : Math.Sin(Math.PI * t)) * alpha * Fade(x, y);
            Point(x, y, ink, opacity * ds * weight);
            prev = (x, y);
        }
    }

    private void Spark(double x, double y, double radius, uint color, double alpha)
    {
        Glow(x, y, radius * 2.3, radius * 2.3, color, alpha * .17);
        Glow(x, y, radius * .72, radius * .72, color, alpha * .43);
        for (var i = 1; i < radius * 2; ++i)
        {
            var a = alpha * .52 * Math.Pow(1 - i / (radius * 2), 2);
            Point(x, y + i * .5, color, a);
            Point(x, y - i * .5, color, a);
            Point(x + i * .38, y, color, a);
            Point(x - i * .38, y, color, a);
        }
        Point(x, y, _ink[3], alpha);
    }

    private void Glow(double x, double y, double rx, double ry, uint ink, double alpha)
    {
        x += CenterX;
        y += CenterY;
        var right = Math.Min(Width - 1, (int)(x + rx));
        var bottom = Math.Min(Height - 1, (int)(y + ry));
        for (var j = Math.Max(0, (int)(y - ry)); j <= bottom; j++)
        {
            var dy = (j - y) / ry;
            for (var i = Math.Max(0, (int)(x - rx)); i <= right; i++)
            {
                var dx = (i - x) / rx;
                var a = 1 - dx * dx - dy * dy;
                if (a > 0) Add(j * Width + i, ink, alpha * a * a * a);
            }
        }
    }

    private void Point(double x, double y, uint ink, double alpha)
    {
        x += CenterX;
        y += CenterY;
        if (x < 0 || y < 0 || x >= Width - 1 || y >= Height - 1 || alpha <= 0) return;
        var i = (int)x + Width * (int)y;
        x -= (int)x; y -= (int)y;
        Add(i, ink, alpha * (1 - x) * (1 - y));
        Add(i + 1, ink, alpha * x * (1 - y));
        Add(i + Width, ink, alpha * (1 - x) * y);
        Add(i + Width + 1, ink, alpha * x * y);
    }

    private void Add(int index, uint ink, double alpha)
    {
        _canvas[index] = (int)StartupArtwork.Blend((uint)_canvas[index], ink, alpha);
    }
}
