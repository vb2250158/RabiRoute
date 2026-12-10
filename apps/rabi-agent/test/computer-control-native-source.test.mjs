import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("native captureAfter source survives cursor restoration but rejects external input", { skip: process.platform !== "win32", timeout: 45000 }, () => {
  const sourcePath = fileURLToPath(new URL("../desktop/computer-native.cs", import.meta.url)).replaceAll("'", "''");
  const script = `
$ErrorActionPreference='Stop'
Add-Type -ReferencedAssemblies System.Web.Extensions,System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase -TypeDefinition ([IO.File]::ReadAllText('${sourcePath}'))
$native=[RabiComputer]
$privateStatic=[Reflection.BindingFlags]'NonPublic,Static'
$privateType=[Reflection.BindingFlags]::NonPublic
$frameType=$native.GetNestedType('Frame',$privateType)
$frame=[Activator]::CreateInstance($frameType,$true)
$source=[Collections.Generic.Dictionary[string,object]]::new()
$source['scope']='virtual'
$source['instanceId']='native-test'
$source['frameId']='capture-after'
$source['kind']='desktop'
$source['coordinateSpace']='capture'
$frameType.GetField('source').SetValue($frame,$source)
$frameType.GetField('created').SetValue($frame,[DateTime]::UtcNow)
$frameType.GetField('imageItems').GetValue($frame).Add('captured-image',[Drawing.Size]::new(16,16))
$native.GetField('frames',$privateStatic).GetValue($null).Add('capture-after',$frame)
$request=[Collections.Generic.Dictionary[string,object]]::new()
$request['instanceId']='native-test'
$ref=[Collections.Generic.Dictionary[string,object]]::new()
$ref['frameId']='capture-after'
$ref['imageItemId']='captured-image'
$validate=$native.GetMethod('ValidateSource',$privateStatic)
function Assert-Fresh {
    $result=$validate.Invoke($null,[object[]]@($request,$ref,$true,$true))
    if($result['imageItemId'] -ne 'captured-image' -or $result['width'] -ne 16){throw 'Original capture source was not preserved.'}
}
function Assert-Stale([string]$reason) {
    try { $null=$validate.Invoke($null,[object[]]@($request,$ref,$true,$true)) }
    catch {
        $cause=$_.Exception
        while($cause.InnerException){$cause=$cause.InnerException}
        if($cause.GetType().Name -ne 'StaleInputSource' -or !$cause.Message.Contains($reason)){throw}
        if($cause.observationScope['scope'] -ne 'virtual'){throw 'Recovery changed the original scope.'}
        return
    }
    throw "Expected stale source rejection: $reason"
}
$inputType=$native.GetNestedType('Input',$privateType)
$input=[Activator]::CreateInstance($inputType,$true)
$unionType=$native.GetNestedType('InputUnion',$privateType)
$union=[Activator]::CreateInstance($unionType,$true)
$mouseType=$native.GetNestedType('MouseInput',$privateType)
$mouse=[Activator]::CreateInstance($mouseType,$true)
$flags=$native.GetField('AbsoluteVirtualMouseMove',$privateStatic).GetRawConstantValue()
$mouseType.GetField('flags').SetValue($mouse,$flags)
$unionType.GetField('mouse').SetValue($union,$mouse)
$inputType.GetField('value').SetValue($input,$union)
$record=$native.GetMethod('RecordForegroundInput',$privateStatic)

# An absolute virtual move from automatic cleanup must preserve the frame
# returned by captureAfter, while an identical move explicitly sent by an Agent must invalidate it.
$null=$record.Invoke($null,[object[]]@($input,$true))
Assert-Fresh
$null=$record.Invoke($null,[object[]]@($input,$false))
Assert-Stale 'desktop received input'
$native.GetField('foregroundInputEpoch',$privateStatic).SetValue($null,[long]0)
$native.GetField('physicalInputEpoch',$privateStatic).SetValue($null,[long]1)
Assert-Stale 'desktop received input'
$native.GetField('physicalInputEpoch',$privateStatic).SetValue($null,[long]0)
$frameType.GetField('created').SetValue($frame,[DateTime]::UtcNow.AddMinutes(-2))
Assert-Stale 'configured cache age'
`;
  const result = spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")
  ], { windowsHide: true, encoding: "utf8", timeout: 40000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
