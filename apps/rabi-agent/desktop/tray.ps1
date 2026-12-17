$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::Out.Flush()
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Web.Extensions
$nativeSource = @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

public sealed class RabiAgentPresentation : ApplicationContext {
    sealed class StatusWindow : Form {
        public Action RefreshColors;
        protected override void WndProc(ref Message message) {
            base.WndProc(ref message);
            // Windows sends these to the hidden dispatch window as well.
            if ((message.Msg == 0x001a || message.Msg == 0x0015 || message.Msg == 0x031a) && RefreshColors != null)
                RefreshColors();
        }
    }
    sealed class MenuColors : ProfessionalColorTable {
        public readonly Color Surface, Text, Selection, Border, Muted;
        public MenuColors(bool dark) {
            Surface = dark ? Color.FromArgb(25,36,46) : Color.White;
            Text = dark ? Color.FromArgb(233,242,247) : Color.FromArgb(17,32,51);
            Selection = dark ? Color.FromArgb(27,58,64) : Color.FromArgb(234,248,249);
            Border = dark ? Color.FromArgb(49,65,79) : Color.FromArgb(219,229,234);
            Muted = dark ? Color.FromArgb(177,195,207) : Color.FromArgb(82,103,122);
        }
        public override Color ToolStripDropDownBackground { get { return Surface; } }
        public override Color MenuBorder { get { return Border; } }
        public override Color MenuItemSelected { get { return Selection; } }
        public override Color MenuItemBorder { get { return Border; } }
        public override Color ImageMarginGradientBegin { get { return Surface; } }
        public override Color ImageMarginGradientMiddle { get { return Surface; } }
        public override Color ImageMarginGradientEnd { get { return Surface; } }
        public override Color SeparatorDark { get { return Border; } }
        public override Color SeparatorLight { get { return Surface; } }
        public override Color CheckBackground { get { return Selection; } }
        public override Color CheckSelectedBackground { get { return Selection; } }
        public override Color CheckPressedBackground { get { return Border; } }
    }
    sealed class MenuRenderer : ToolStripProfessionalRenderer {
        readonly MenuColors colors;
        public MenuRenderer(MenuColors colors) : base(colors) { this.colors = colors; }
        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
            e.TextColor = e.Item.Enabled ? colors.Text : colors.Muted;
            base.OnRenderItemText(e);
        }
    }
    public static string IconPath { get; set; }
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly Icon windowIcon;
    readonly Icon trayIcon;
    readonly NotifyIcon tray = new NotifyIcon();
    readonly StatusWindow window = new StatusWindow();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly Label heading = new Label();
    readonly TextBox details = new TextBox();
    readonly ToolStripMenuItem state = new ToolStripMenuItem("正在启动");
    readonly ToolStripMenuItem start = new ToolStripMenuItem("启动连接器");
    readonly ToolStripMenuItem pause = new ToolStripMenuItem("停止连接器");
    readonly ToolStripMenuItem restart = new ToolStripMenuItem("重启连接器");
    readonly ToolStripMenuItem reconnect = new ToolStripMenuItem("重新连接主机");
    readonly ToolStripMenuItem checkUpdate = new ToolStripMenuItem("检查/更新 程序");
    readonly ToolStripMenuItem manager = new ToolStripMenuItem("打开主机管理页");
    readonly ToolStripMenuItem startup = new ToolStripMenuItem("开机启动");
    readonly ToolStripMenuItem exit = new ToolStripMenuItem("退出此节点");
    bool ownerAlive = true;

    public RabiAgentPresentation() {
        windowIcon = new Icon(IconPath);
        trayIcon = new Icon(windowIcon, SystemInformation.SmallIconSize);
        window.Icon = windowIcon;
        window.Text = "Rabi 节点端 · 状态与日志";
        window.Size = new Size(640, 480);
        window.MinimumSize = new Size(360, 260);
        window.Padding = new Padding(14);
        window.StartPosition = FormStartPosition.CenterScreen;
        window.ShowInTaskbar = true;
        heading.Dock = DockStyle.Top; heading.Height = 42;
        heading.AutoEllipsis = true; heading.TextAlign = ContentAlignment.MiddleLeft;
        heading.Text = state.Text;
        details.Multiline = true; details.ReadOnly = true;
        details.BorderStyle = BorderStyle.None;
        details.ScrollBars = ScrollBars.Vertical; details.Dock = DockStyle.Fill;
        details.Font = new Font("Microsoft YaHei UI", 10);
        heading.Font = details.Font;
        window.Controls.Add(details);
        window.Controls.Add(heading);
        window.FormClosing += (s, e) => { if (ownerAlive) { e.Cancel = true; window.Hide(); } };
        state.Enabled = false;
        menu.Items.Add(state);
        menu.Items.Add("状态与日志", null, (s, e) => ShowDetails());
        menu.Items.Add(new ToolStripSeparator());
        foreach (var item in new[] { start, pause, restart, reconnect, checkUpdate, manager, startup, exit }) menu.Items.Add(item);
        start.Click += (s,e) => Send("start");
        pause.Click += (s,e) => Send("pause");
        restart.Click += (s,e) => Send("restart");
        reconnect.Click += (s,e) => Send("reconnect");
        checkUpdate.Click += (s,e) => Send("check-update");
        manager.Click += (s,e) => Send("open-manager");
        startup.Click += (s,e) => Send("startup", !startup.Checked);
        exit.Click += (s,e) => Send("exit");
        window.RefreshColors = ApplySystemTheme;
        ApplySystemTheme();
        tray.Icon = trayIcon; tray.Text = "Rabi 节点端 · 正在启动";
        tray.ContextMenuStrip = menu; tray.Visible = true;
        tray.DoubleClick += (s,e) => ShowDetails();
        // Create the dispatch handle before the reader can publish a snapshot.
        var handle = window.Handle;
        var reader = new Thread(ReadOwner); reader.IsBackground = true; reader.Start();
        Emit(new { type = "ready" });
    }
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr handle, int command);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr SendMessage(IntPtr handle, int message, IntPtr wParam, IntPtr lParam);

    void ApplySystemTheme() {
        bool dark = SystemColors.Window.GetBrightness() < .5f;
        try {
            var setting = Microsoft.Win32.Registry.GetValue(
                @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", null);
            if (setting is int) dark = (int)setting == 0;
        } catch (System.IO.IOException) {} catch (UnauthorizedAccessException) {} catch (System.Security.SecurityException) {}
        PaintChrome(window, heading, details, menu, dark, SystemInformation.HighContrast);
    }
    static void PaintChrome(Form form, Label header, TextBox log, ContextMenuStrip context, bool dark, bool contrast) {
        var colors = new MenuColors(dark);
        form.BackColor = log.BackColor = contrast ? SystemColors.Window : colors.Surface;
        form.ForeColor = log.ForeColor = contrast ? SystemColors.WindowText : colors.Text;
        header.BackColor = contrast ? SystemColors.Highlight : colors.Selection;
        header.ForeColor = contrast ? SystemColors.HighlightText : colors.Text;
        context.BackColor = contrast ? SystemColors.Menu : colors.Surface;
        context.ForeColor = contrast ? SystemColors.MenuText : colors.Text;
        context.Renderer = contrast ? (ToolStripRenderer)new ToolStripSystemRenderer() : new MenuRenderer(colors);
        context.Invalidate();
    }
    static void SetDetails(TextBox log, string text) {
        text = text.Replace("\r\n", "\n").Replace("\n", Environment.NewLine);
        if (log.Text == text) return;
        // Retain a visible selection and scroll anchor across owner snapshots.
        if (!log.IsHandleCreated) { log.Text = text; return; }
        const int FirstVisibleLine = 0x00ce, LineScroll = 0x00b6;
        int first = SendMessage(log.Handle, FirstVisibleLine, IntPtr.Zero, IntPtr.Zero).ToInt32();
        int start = log.SelectionStart;
        string selected = log.SelectedText;
        log.Text = text;
        int found = selected.Length == 0 ? -1 : text.IndexOf(selected, StringComparison.Ordinal);
        if (found >= 0 && start + selected.Length <= text.Length && text.Substring(start, selected.Length) == selected)
            found = start;
        log.Select(found < 0 ? Math.Min(start, text.Length) : found, found < 0 ? 0 : selected.Length);
        int current = SendMessage(log.Handle, FirstVisibleLine, IntPtr.Zero, IntPtr.Zero).ToInt32();
        if (current != first) SendMessage(log.Handle, LineScroll, IntPtr.Zero, new IntPtr(first - current));
    }
    void ShowDetails() {
        window.Show();
        // A hidden Windows launch can override the first ShowWindow call.
        // Explicitly restore on a user action, never on a background snapshot.
        ShowWindow(window.Handle, 9); // SW_RESTORE
        window.Activate();
    }
    void Emit(object value) { lock(json) { Console.WriteLine(json.Serialize(value)); Console.Out.Flush(); } }
    void Send(string action, bool enabled = false) { Emit(new { type = "command", action, enabled }); }
    void ReadOwner() {
        try {
            string line;
            while ((line = Console.ReadLine()) != null) {
                if (line.Length > 65536) break;
                Dictionary<string,object> data;
                lock(json) { data = json.Deserialize<Dictionary<string,object>>(line); }
                if (data == null || !data.ContainsKey("type")) continue;
                if (Convert.ToString(data["type"]) == "show") {
                    window.BeginInvoke(new Action(ShowDetails));
                    continue;
                }
                if (Convert.ToString(data["type"]) != "snapshot") continue;
                window.BeginInvoke(new Action(() => Render(data)));
            }
        } catch { /* Pipe closure ends presentation; no fallback owner. */ }
        try { window.BeginInvoke(new Action(() => ExitThread())); } catch { }
    }
    string Text(Dictionary<string,object> data, string key) { return data.ContainsKey(key) ? Convert.ToString(data[key]) : ""; }
    bool Flag(Dictionary<string,object> data, string key) { return data.ContainsKey(key) && data[key] is bool && (bool)data[key]; }
    void Render(Dictionary<string,object> data) {
        state.Text = Text(data, "summary");
        heading.Text = state.Text;
        var nodeLabel = Text(data, "nodeLabel");
        window.Text = string.IsNullOrEmpty(nodeLabel) ? "Rabi 节点端 · 状态与日志" : "Rabi 节点端 · " + nodeLabel;
        var tooltip = string.IsNullOrEmpty(nodeLabel) ? "Rabi 节点端 · " + state.Text : "Rabi 节点端 · " + nodeLabel;
        tray.Text = tooltip.Length > 63 ? tooltip.Substring(0,63) : tooltip;
        bool running = Flag(data, "running");
        bool busy = Flag(data, "busy");
        start.Enabled = !running && !busy;
        pause.Enabled = running && !busy;
        restart.Enabled = running && !busy;
        reconnect.Enabled = data.ContainsKey("canReconnect") ? Flag(data, "canReconnect") : running && !busy;
        checkUpdate.Enabled = running && !busy;
        manager.Enabled = Flag(data, "canOpenManager");
        startup.Checked = Flag(data, "startup");
        SetDetails(details, Text(data, "details"));
        Emit(new { type = "rendered", summary = state.Text, nodeLabel, startup = startup.Checked, running, visible = tray.Visible, checkUpdate = checkUpdate.Enabled });
    }
    protected override void ExitThreadCore() {
        ownerAlive = false; window.RefreshColors = null; tray.Visible = false; tray.Dispose();
        menu.Dispose(); window.Dispose();
        trayIcon.Dispose(); windowIcon.Dispose(); base.ExitThreadCore();
    }
    [STAThread] public static void Run() { Application.EnableVisualStyles(); Application.Run(new RabiAgentPresentation()); }
}
'@
$nativeHash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($nativeSource.Replace("`r`n", "`n")))).Replace('-', '').ToLowerInvariant()
$nativeAssembly = Join-Path $PSScriptRoot "../dist/native/tray-$nativeHash.dll"
if (Test-Path -LiteralPath $nativeAssembly) {
    Add-Type -Path $nativeAssembly
} else {
    Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing,System.Web.Extensions -TypeDefinition $nativeSource
}
[RabiAgentPresentation]::IconPath = Join-Path $PSScriptRoot 'rabi-agent.ico'
[RabiAgentPresentation]::Run()
