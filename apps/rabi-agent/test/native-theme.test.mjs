import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("WinForms palette repaint preserves hidden controls, recording identity and selected log text", {
  skip: process.platform !== "win32", timeout: 90000
}, () => {
  // Compile both release inputs in-memory. Do not start either owner, install
  // input hooks, create a NotifyIcon, or invoke any capture or control action.
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$source = [IO.File]::ReadAllText((Join-Path $PWD 'computer-native.cs'))
Add-Type -ReferencedAssemblies System.Web.Extensions,System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase -TypeDefinition $source
$lines = [IO.File]::ReadAllLines((Join-Path $PWD 'tray.ps1'))
$start = [Array]::IndexOf($lines, '$nativeSource = @' + "'")
$end = [Array]::IndexOf($lines, "'@")
if ($start -lt 0 -or $end -le $start) { throw 'Missing native tray source' }
Add-Type -ReferencedAssemblies System.Web.Extensions,System.Drawing,System.Windows.Forms -TypeDefinition ($lines[($start+1)..($end-1)] -join [Environment]::NewLine)
$private = [Reflection.BindingFlags]'NonPublic,Static'
$instance = [Reflection.BindingFlags]'NonPublic,Instance'
$nested = [Reflection.BindingFlags]::NonPublic
$native = [RabiComputer]
$theme = $native.GetNestedType('ToolbarTheme', $nested)
$resolve = $theme.GetMethod('Resolve')
$json = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$system = $json.DeserializeObject('{"theme":"system"}')
$dark = $resolve.Invoke($null, @($system,$true,$false))
$light = $resolve.Invoke($null, @($system,$false,$false))
$hc = $resolve.Invoke($null, @($system,$true,$true))
if ($dark.surface.GetBrightness() -ge $light.surface.GetBrightness() -or
    $hc.surface -ne [Drawing.SystemColors]::Window) { throw 'System colors not applied' }
$bar = [Activator]::CreateInstance($native.GetNestedType('ControlBar',$nested),$true)
$record = [Activator]::CreateInstance($native.GetNestedType('RecordingBar',$nested),$true)
$form = [Windows.Forms.Form]::new()
$header = [Windows.Forms.Label]::new()
$log = [Windows.Forms.TextBox]::new()
$menu = [Windows.Forms.ContextMenuStrip]::new()
try {
    $native.GetField('bar',$private).SetValue($null,$bar)
    $native.GetField('recordingBar',$private).SetValue($null,$record)
    $bar.GetType().GetField('dismissedKey',$instance).SetValue($bar,'dismissed')
    $record.GetType().GetField('recordingId',$instance).SetValue($record,'paused-fixture')
    $record.GetType().GetField('paused',$instance).SetValue($record,$true)
    $record.GetType().GetField('until',$instance).SetValue($record,[long]1500)
    $record.GetType().GetMethod('ApplyScale',$instance).Invoke($record,@($true))
    $close = $bar.GetType().GetField('close',$instance).GetValue($bar)
    $stop = $record.GetType().GetField('stop',$instance).GetValue($record)
    $message = $json.DeserializeObject('{"presentationTheme":{"theme":"custom:fixture","customTheme":{"id":"custom:fixture","colors":{"canvas":"#102030","surface":"#102030","accent":"#56cdee","warning":"#FFA122","text":"#102030"},"styles":{"cornerRadius":9}}}}')
    $update = $native.GetMethod('UpdateAgentPresentation',$private)
    $update.Invoke($null,@($message))
    if (![Windows.Forms.SystemInformation]::HighContrast) {
        if ($bar.BackColor.Name -ne 'ff102030' -or $bar.ForeColor.ToArgb() -ne [Drawing.Color]::White.ToArgb() -or
            $close.BackColor.Name -ne 'ff56cdee' -or $stop.BackColor.Name -ne 'ffffa122' -or !$bar.Region) {
            throw 'Custom colors, legibility or paused button lost'
        }
        $message['presentationTheme']['customTheme']['colors']['accent'] = '#a00456'
        $update.Invoke($null,@($message))
        if ($close.BackColor.Name -ne 'ffa00456') { throw 'Same-ID update missed the live button' }
    }
    if ($record.Width -ne 446 -or $record.Visible -or $bar.Visible -or
        $bar.GetType().GetField('dismissedKey',$instance).GetValue($bar) -ne 'dismissed' -or
        $record.GetType().GetField('recordingId',$instance).GetValue($record) -ne 'paused-fixture' -or
        $record.GetType().GetField('until',$instance).GetValue($record) -ne 1500) { throw 'Theme reset operation lifetime' }
    $log.Multiline = $true
    $log.ReadOnly = $true
    $handle = $log.Handle
    $render = [RabiAgentPresentation].GetMethod('SetDetails',$private)
    $render.Invoke($null,@($log,'before selected after'))
    $log.Select(7,8)
    $action = $menu.Items.Add('keep me')
    $action.Checked = $true
    $paint = [RabiAgentPresentation].GetMethod('PaintChrome',$private)
    foreach ($isDark in @($true,$false)) {
        $paint.Invoke($null,@($form,$header,$log,$menu,$isDark,$false))
        if (($log.BackColor.GetBrightness() -lt .5) -ne $isDark -or $menu.BackColor -ne $log.BackColor) {
            throw 'Tray/log did not follow the system scheme'
        }
    }
    $paint.Invoke($null,@($form,$header,$log,$menu,$true,$true))
    $render.Invoke($null,@($log,'a longer prefix selected after'))
    if (!$action.Checked -or $menu.Items[0] -ne $action -or $handle -ne $log.Handle -or
        $log.BackColor -ne [Drawing.SystemColors]::Window -or $log.SelectedText -ne 'selected') {
        throw 'Tray theme reset log or menu state'
    }
} finally {
    foreach ($control in @($menu,$log,$header,$form,$record,$bar)) { $control.Dispose() }
}
`;
  const result = spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")
  ], { cwd: fileURLToPath(new URL("../desktop", import.meta.url)), windowsHide: true, encoding: "utf8", timeout: 85000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
