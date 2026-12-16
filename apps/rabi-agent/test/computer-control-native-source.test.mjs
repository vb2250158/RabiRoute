import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("a verified immediate video move publishes its final pointer once and preserves input ownership", { skip: process.platform !== "win32", timeout: 45000 }, () => {
  const sourcePath = fileURLToPath(new URL("../desktop/computer-native.cs", import.meta.url)).replaceAll("'", "''");
  const script = `
$ErrorActionPreference='Stop'
# Compile an isolated copy with no input injection and no dependency on the user's physical mouse buttons.
$src=[IO.File]::ReadAllText('${sourcePath}')
$src=$src.Replace('[DllImport("user32.dll",SetLastError=true)] static extern uint SendInput(uint count,Input[] inputs,int size);',
    'public static int sends,redraws,layouts; public static short button; static uint SendInput(uint count,Input[] inputs,int size){sends++;return count;}')
$src=$src.Replace('[DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);','static short GetAsyncKeyState(int key){return button;}')
if(!$src.Contains('sends++;return count;') -or $src.Contains('extern uint SendInput') -or $src.Contains('extern short GetAsyncKeyState')){throw 'Input stubs not installed.'}
$src=$src.Replace('static void Redraw(){','static void Redraw(){redraws++;').Replace('static string LayoutRevision(){','static string LayoutRevision(){layouts++;')
Add-Type -ReferencedAssemblies System.Web.Extensions,System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase -TypeDefinition $src
$native=[RabiComputer]
$private=[Reflection.BindingFlags]'NonPublic,Static'
$json=[Web.Script.Serialization.JavaScriptSerializer]::new()
$batch=$json.DeserializeObject('{"action":"input.execute","requestId":"move-1","instanceId":"fixture","controlSessionId":"web","inputMode":"shared","webLiveInput":true,"actions":[{"type":"move","x":3,"y":4}]}')
$source=$json.DeserializeObject('{"instanceId":"fixture","kind":"desktop","scope":"virtual","coordinateSpace":"capture","coordinateVariant":"image","frameId":"frame","imageItemId":"image","desktopCoordinateId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","width":16,"height":16,"bounds":{"x":10,"y":20,"width":32,"height":48}}')
$source['layoutRevision']=$native.GetMethod('LayoutRevision',$private).Invoke($null,@())
$batch['source']=$source
$pinned=[Activator]::CreateInstance($native.GetNestedType('DesktopCoordinateSource',[Reflection.BindingFlags]::NonPublic),$true)
$pinned.controlSessionId='web'
$pinned.source=$source
$native.GetField('desktopCoordinateSource',$private).SetValue($null,$pinned)
$native.GetField('session',$private).SetValue($null,'web')
$native.GetField('webDesktopSession',$private).SetValue($null,'web')
function Invoke-TestMove {
    [RabiComputer]::sends=0
    [RabiComputer]::redraws=0
    [RabiComputer]::layouts=0
    $native.GetMethod('ExecuteInputBatch',$private).Invoke($null,[object[]]@($batch))
}
$output=Invoke-TestMove
$point=$native.GetField('pointer',$private).GetValue($null)
if($output['state'] -ne 'injected' -or $output['releaseState'] -ne 'released' -or $output['returnState']['layoutRevision'] -ne $source['layoutRevision'] -or
    [RabiComputer]::sends -ne 1 -or [RabiComputer]::redraws -ne 1 -or [RabiComputer]::layouts -ne 1 -or $point.X -ne 16 -or $point.Y -ne 32 -or
    !$native.GetField('pointerVisible',$private).GetValue($null) -or $native.GetField('presentationPhase',$private).GetValue($null) -ne 'returned' -or
    $native.GetField('presentationRequestId',$private).GetValue($null) -ne 'move-1'){throw 'Expected one verified move with the final pointer and receipt.'}
$buttons=$native.GetField('ownedButtons',$private).GetValue($null)
$null=$buttons.Add(4)
$batch['actions'][0]['durationMs']=0
$output=Invoke-TestMove
if($output['releaseState'] -ne 'held' -or !$buttons.Contains(4) -or [RabiComputer]::redraws -ne 1){throw 'Lost drag ownership.'}
$buttons.Clear()
$batch['actions'][0]['durationMs']=1
$output=Invoke-TestMove
if($output['state'] -ne 'injected' -or [RabiComputer]::redraws -lt 4){throw 'Timed moves need progress feedback.'}
$batch['actions'][0]['durationMs']=0
[RabiComputer]::button=-1
$output=Invoke-TestMove
if($output['state'] -ne 'yielded' -or [RabiComputer]::sends -ne 0){throw 'A physical mouse button must retain priority.'}
[RabiComputer]::button=0
$native.GetField('desktopLayoutEpoch',$private).SetValue($null,[long]1)
$output=Invoke-TestMove
if($output['errorCode'] -ne 'COMPUTER_DESKTOP_LAYOUT_CHANGED' -or [RabiComputer]::sends -ne 0){throw 'A stale pointer was admitted.'}
`;
  const result = spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")
  ], { windowsHide: true, encoding: "utf8", timeout: 40000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("native captureAfter and desktop video sources enforce their own lifetime and input identity", { skip: process.platform !== "win32", timeout: 45000 }, () => {
  const sourceUrl = new URL("../desktop/computer-native.cs", import.meta.url);
  assert.match(readFileSync(sourceUrl, "utf8"), /activeInputLayoutEpoch=webLive&&usesMouse\?/);
  const sourcePath = fileURLToPath(sourceUrl).replaceAll("'", "''");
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
$frameType.GetField('created').SetValue($frame,[DateTime]::UtcNow)
$native.GetField('webDesktopSession',$privateStatic).SetValue($null,'original-web-control')
$layoutChange=$native.GetMethod('PublishDesktopLayoutChange',$privateStatic)
$savedOutput=[Console]::Out
$events=[IO.StringWriter]::new()
[Console]::SetOut($events)
try { $null=$layoutChange.Invoke($null,[object[]]@()) }
finally { [Console]::SetOut($savedOutput) }
$event=$events.ToString() | ConvertFrom-Json
if($event.event -ne 'desktop-layout-changed' -or $event.data.controlSessionId -ne 'original-web-control' -or $event.data.desktopLayoutEpoch -ne 1){
    throw 'The native layout event did not carry the original desktop control identity and epoch.'
}
Assert-Stale 'display layout changed'
$frameType.GetField('layoutEpoch').SetValue($frame,[long]1)
Assert-Fresh
$sessionField=$native.GetField('session',$privateStatic)
$webSessionField=$native.GetField('webDesktopSession',$privateStatic)
$sessionField.SetValue($null,'original-web-control')
$native.GetField('activeInputRequest',$privateStatic).SetValue($null,'in-progress')
$native.GetField('activeInputLayoutEpoch',$privateStatic).SetValue($null,[long]0)
$checkInput=$native.GetMethod('CheckInput',$privateStatic)
try {
    $null=$checkInput.Invoke($null,[object[]]@('original-web-control','in-progress'))
    throw 'The old native batch epoch was accepted.'
}
catch {
    $cause=$_.Exception
    while($cause.InnerException){$cause=$cause.InnerException}
    if($cause.GetType().Name -ne 'DesktopPointerLayoutChanged' -or $cause.Message -ne 'native-input-layout-changed'){throw}
}
# A keyboard-only batch does not bind pointer geometry. The same live input
# session and request remain valid after the layout epoch changes.
$native.GetField('activeInputLayoutEpoch',$privateStatic).SetValue($null,[long]-1)
$null=$checkInput.Invoke($null,[object[]]@('original-web-control','in-progress'))
$source['layoutRevision']=$native.GetMethod('LayoutRevision',$privateStatic).Invoke($null,[object[]]@())
$liveSource=[Collections.Generic.Dictionary[string,object]]::new($source)
$liveSource['imageItemId']='captured-image'
$liveSource['coordinateVariant']='image'
$liveSource['width']=16
$liveSource['height']=16
$request['controlSessionId']='original-web-control'
$request['desktopCoordinateId']='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
$request['desktopLayoutEpoch']=1
$request['source']=$liveSource
$bound=$native.GetMethod('BindDesktopCoordinateSource',$privateStatic).Invoke($null,[object[]]@($request))
$pinned=$bound.GetType().GetProperty('source').GetValue($bound,$null)
$resolve=$native.GetMethod('ResolveDesktopCoordinateSource',$privateStatic)
function Assert-GrantRejected([bool]$webLive,[string]$reason) {
    try { $null=$resolve.Invoke($null,[object[]]@($request,$pinned,$webLive)) }
    catch {
        $cause=$_.Exception
        while($cause.InnerException){$cause=$cause.InnerException}
        if(!$cause.Message.Contains($reason)){throw}
        return
    }
    throw "Expected desktop coordinate source rejection: $reason"
}
$null=$native.GetField('frames',$privateStatic).GetValue($null).Remove('capture-after')
$retained=$resolve.Invoke($null,[object[]]@($request,$pinned,$true))
if($retained['width'] -ne 16 -or $retained['desktopCoordinateId'] -ne $request['desktopCoordinateId']){
    throw 'Live desktop geometry was lost with its bitmap.'
}
Assert-GrantRejected $false 'requires live WebGUI input'
$sessionField.SetValue($null,'another-web-control')
$webSessionField.SetValue($null,'another-web-control')
$request['controlSessionId']='another-web-control'
Assert-GrantRejected $true 'original desktop media source has ended'
$sessionField.SetValue($null,'original-web-control')
$webSessionField.SetValue($null,'original-web-control')
$request['controlSessionId']='original-web-control'
$layoutEpochField=$native.GetField('desktopLayoutEpoch',$privateStatic)
$layoutEpochField.SetValue($null,[long]2)
Assert-GrantRejected $true 'media layout changed'
$layoutEpochField.SetValue($null,[long]1)

# Simulate an old browser pointer request arriving after native notified the
# same session. The physical-held flags ensure this fixture never calls SendInput.
$keyboard=$native.GetField('ownedKeys',$privateStatic).GetValue($null)
$pointer=$native.GetField('ownedButtons',$privateStatic).GetValue($null)
$physical=$native.GetField('physicalHeld',$privateStatic).GetValue($null)
$physical[0xa0]=1
$physical[1]=1
$expiryField=$native.GetField('webInputExpires',$privateStatic)
$expiry=[Diagnostics.Stopwatch]::GetTimestamp()+30*[Diagnostics.Stopwatch]::Frequency
function Hold-TestInput {
    $null=$keyboard.Add(0xa0)
    $null=$pointer.Add(2)
    $expiryField.SetValue($null,[long]$expiry)
}
$batch=[Collections.Generic.Dictionary[string,object]]::new()
$batch['action']='input.perform'
$batch['controlSessionId']='original-web-control'
$batch['instanceId']='native-test'
$batch['requestId']='late-pointer'
$batch['inputMode']='shared'
$batch['webLiveInput']=$true
$batch['source']=$pinned
$move=[Collections.Generic.Dictionary[string,object]]::new()
$move['type']='move'
$wait=[Collections.Generic.Dictionary[string,object]]::new()
$wait['type']='wait'
$batch['actions']=[object[]]@($move,$wait,$move)
$executeBatch=$native.GetMethod('ExecuteInputBatch',$privateStatic)
[Console]::SetOut($events)
try {
    $null=$layoutChange.Invoke($null,[object[]]@())
    Hold-TestInput
    $rejected=$executeBatch.Invoke($null,[object[]]@($batch))
    if($rejected['state'] -ne 'failed' -or $rejected['errorCode'] -ne 'COMPUTER_DESKTOP_LAYOUT_CHANGED' -or
        $rejected['reason'] -ne 'The desktop media layout changed.' -or
        $rejected['injectedEvents'] -ne 0 -or $rejected['releaseState'] -ne 'held' -or
        $pointer.Count -ne 0 -or !$keyboard.Contains(0xa0) -or $expiryField.GetValue($null) -ne $expiry){
        throw 'A stale pointer request did not release only the pointer while preserving the original keyboard lease.'
    }
    Hold-TestInput
    $wrong=[Collections.Generic.Dictionary[string,object]]::new($pinned)
    $wrong['desktopCoordinateId']='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    $batch['source']=$wrong
    $failed=$executeBatch.Invoke($null,[object[]]@($batch))
    if($failed['state'] -ne 'failed' -or $failed['reason'] -notlike '*source has ended*' -or
        $failed['injectedEvents'] -ne 0 -or $failed['releaseState'] -ne 'released' -or $pointer.Count -ne 0 -or $keyboard.Count -ne 0){
        throw 'An unrelated native input failure no longer performs complete cleanup.'
    }
    Hold-TestInput
    $key=[Collections.Generic.Dictionary[string,object]]::new()
    $key['type']='keyDown'
    $batch['source']=$pinned
    $batch['actions']=[object[]]@($move,$key)
    $mixed=$executeBatch.Invoke($null,[object[]]@($batch))
    if($mixed['state'] -ne 'failed' -or $mixed['injectedEvents'] -ne 0 -or $mixed['releaseState'] -ne 'released' -or
        $pointer.Count -ne 0 -or $keyboard.Count -ne 0){
        throw 'A mixed-input failure must release all owned inputs.'
    }
} finally { [Console]::SetOut($savedOutput) }
$native.GetField('idleSeconds',$privateStatic).SetValue($null,[double]0.001)
$native.GetField('lastActivity',$privateStatic).GetValue($null).Restart()
Start-Sleep -Milliseconds 30
Assert-GrantRejected $true 'input grant has expired'
`;
  const result = spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")
  ], { windowsHide: true, encoding: "utf8", timeout: 40000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
