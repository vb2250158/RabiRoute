import { spawn } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import type { WindowsCodexDesktopTarget } from "./windowsDesktopRepairLifecycle.js";

// A separate STA window survives the Desktop restart. Only the button can
// authorize it. All file names are plain data, never PowerShell or markup.
const dialog = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework
$plan = $env:RABI_REPAIR_PLAN | ConvertFrom-Json
[xml]$xml = @'
<Window xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
 Title="RabiRoute · Codex 直连" Width="652" SizeToContent="Height" WindowStartupLocation="CenterScreen"
 Background="{DynamicResource {x:Static SystemColors.WindowBrushKey}}" Foreground="{DynamicResource {x:Static SystemColors.WindowTextBrushKey}}"
 FontFamily="Microsoft YaHei UI" FontSize="14" Topmost="True" ResizeMode="CanResizeWithGrip">
 <Window.Resources>
  <Style TargetType="TextBox">
   <Setter Property="BorderThickness" Value="0"/><Setter Property="IsReadOnly" Value="True"/>
   <Setter Property="Background" Value="Transparent"/><Setter Property="TextWrapping" Value="Wrap"/>
   <Setter Property="Padding" Value="0,3,0,8"/><Setter Property="FontSize" Value="13"/>
  </Style>
 </Window.Resources>
 <DockPanel Margin="24,20">
  <StackPanel DockPanel.Dock="Bottom">
   <ProgressBar Name="progress" Minimum="0" Maximum="5" Height="6" Visibility="Collapsed" Margin="0,12,0,0"/>
   <TextBlock Name="status" TextWrapping="Wrap" Margin="0,12,0,14"/>
   <StackPanel Orientation="Horizontal" HorizontalAlignment="Right">
    <Button Name="cancel" Padding="20,7" IsCancel="True" IsDefault="True">暂不重启</Button>
    <Button Name="accept" Padding="20,7" Margin="10,0,0,0">安装补丁并重启 Codex</Button>
   </StackPanel>
  </StackPanel>
  <ScrollViewer VerticalScrollBarVisibility="Auto">
   <StackPanel>
    <TextBlock Name="title" FontSize="21" FontWeight="SemiBold" Text="要重启这个 Codex 吗？"/>
    <TextBlock Name="warning" Margin="0,8,0,14" TextWrapping="Wrap">重启会中断正在执行的任务。请先保存工作，核对下方进程。</TextBlock>
    <TextBlock Name="identity" FontWeight="SemiBold"/>
    <TextBox Name="desktop"/>
    <TextBlock Name="server" FontWeight="SemiBold"/>
    <TextBox Name="backend"/>
    <Separator Margin="0,4,0,12"/>
    <TextBlock FontWeight="SemiBold">新增或复用直连启动器、脚本和配置</TextBlock>
    <TextBox Name="directory"/>
    <TextBlock FontWeight="SemiBold">写入或替换激活记录（验证通过后才切换 active.json）</TextBlock>
    <TextBox Name="records"/>
    <TextBlock TextWrapping="Wrap">启动参数只作用于本次进程。保留商店安装文件、原后端和聊天记录。</TextBlock>
   </StackPanel>
  </ScrollViewer>
 </DockPanel>
</Window>
'@
$window = [Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($xml))
$window.MaxHeight = [Windows.SystemParameters]::WorkArea.Height
$window.MaxWidth = [Windows.SystemParameters]::WorkArea.Width
$window.FindName('identity').Text = "Codex  $($plan.version)    ·    PID $($plan.processId)    ·    " + ([datetime]$plan.started).ToLocalTime().ToString('yyyy-MM-dd HH:mm:ss') + ' 启动'
$window.FindName('desktop').Text = $plan.desktop
$window.FindName('server').Text = "运行中的后端    ·    PID $($plan.backendPid)"
$window.FindName('backend').Text = $plan.original
$window.FindName('directory').Text = $plan.directory
$window.FindName('records').Text = $plan.records -join [Environment]::NewLine
$accept = $window.FindName('accept')
$cancel = $window.FindName('cancel')
$status = $window.FindName('status')
$bar = $window.FindName('progress')
$title = $window.FindName('title')
$status.Text = '45 秒内未确认将取消修复。取消后保留原进程。'
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$script:line = $reader.ReadLineAsync()
$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromMilliseconds(150)
$accept.Add_Click({
 $window.FindName('warning').Visibility = 'Collapsed'
 $accept.IsEnabled = $false
 $accept.Visibility = 'Collapsed'
 $cancel.Visibility = 'Collapsed'
 $cancel.IsEnabled = $false
 $title.Text = '正在修复 Codex 直连'
 $status.Text = '正在核对原进程和后端…'
 $bar.Visibility = 'Visible'
 $bar.Value = 1
 [Console]::WriteLine('confirmed')
})
$timer.Add_Tick({
 if (!$script:line.IsCompleted) { return }
 $message = $script:line.Result
 if (!$message) { $cancel.IsEnabled = $true; $window.Close(); return }
 $update = $message | ConvertFrom-Json
 $status.Text = $update.text
 $bar.Value = $update.step
 if ($update.done) {
  $timer.Stop()
  $title.Text = $update.title
  $cancel.Content = '关闭'
  $cancel.Visibility = 'Visible'
  $cancel.IsEnabled = $true
  if ($update.step -lt 5) { $bar.Visibility = 'Collapsed' }
 } else { $script:line = $reader.ReadLineAsync() }
})
$window.Add_Closing({param($sender,$eventArgs) $eventArgs.Cancel = !$cancel.IsEnabled})
$timer.Start()
[void]$window.ShowDialog()
$timer.Stop()
`;

export function openRepairDialog(target: WindowsCodexDesktopTarget, directory: string, signal: AbortSignal) {
  const records = ["pending-activation.json", "active.json"].map(file => path.join(path.dirname(directory), file));
  const shell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(shell, ["-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(dialog, "utf16le").toString("base64")], {
    windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, RABI_REPAIR_PLAN: JSON.stringify({ ...target, version: target.packageId.split("_")[1], directory, records }) }
  });
  child.stdin.on("error", () => {}); // Closing the window can race a progress update.
  const lines = createInterface({ input: child.stdout });
  const consent = new Promise<void>((resolve, reject) => {
    const cancel = () => reject(new Error("已取消本次修复，未重启 Codex。"));
    const timeout = setTimeout(() => abort(), 45_000);
    const clear = () => { clearTimeout(timeout); signal.removeEventListener("abort", abort); };
    const abort = () => { clear(); cancel(); child.stdin.end(); };
    child.once("error", () => { clear(); reject(new Error("无法打开本机确认窗口，已停止修复。")); });
    child.once("close", () => { clear(); cancel(); });
    lines.once("line", line => { clear(); if (line === "confirmed") resolve(); else cancel(); });
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  function progress(step: number, text: string, title?: string) {
    if (!child.stdin.writable) return;
    child.stdin.write(JSON.stringify({ step, text, title, done: !!title }) + "\n");
    if (title) { child.stdin.end(); child.unref(); }
  }
  return { consent, progress };
}
