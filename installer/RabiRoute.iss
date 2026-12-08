#define AppName "RabiRoute"
#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef PortableZip
  #define PortableZip "..\output\windows\RabiRoute-portable.zip"
#endif
#ifndef ReleaseId
  #define ReleaseId "invalid-release"
#endif
#ifndef OutputDir
  #define OutputDir "..\output\windows"
#endif
#ifndef OutputBaseFilename
  #define OutputBaseFilename "RabiRoute-Setup"
#endif
#ifndef ComponentDefinitions
  #error ComponentDefinitions must point to the generated installer-components.iss
#endif
#include ComponentDefinitions

[Setup]
AppId={{8AA50E6D-E598-4A16-AEE5-9117EC9D3756}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=vb2250158
AppPublisherURL=https://github.com/vb2250158/RabiRoute
AppSupportURL=https://github.com/vb2250158/RabiRoute/issues
AppUpdatesURL=https://github.com/vb2250158/RabiRoute/releases
DefaultDirName={localappdata}\Programs\RabiRoute
DefaultGroupName=RabiRoute
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename={#OutputBaseFilename}
SetupIconFile=..\assets\rabiroute-icon.ico
UninstallDisplayIcon={app}\assets\rabiroute-icon.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
RestartApplications=no
ChangesEnvironment=no
VersionInfoVersion={#AppVersion}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Types]
Name: "base"; Description: "基础安装"
Name: "custom"; Description: "自定义安装"; Flags: iscustom

[Components]
#include ComponentEntries

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "autostart"; Description: "登录 Windows 后启动 RabiRoute"; GroupDescription: "启动选项"; Flags: unchecked; Check: IsNewInstall

[Files]
; Core and the desktop runtime are always installed, so they ship inside the
; installer. Optional modules are fetched during install and verified against the
; SHA-256 values baked in at build time.
#include ComponentFiles
Source: "..\scripts\Install-RabiRouteReleaseTransaction.ps1"; Flags: dontcopy
Source: "..\scripts\windows-release-components.json"; Flags: dontcopy
Source: "..\scripts\windows-release-component-selection.ps1"; Flags: dontcopy
Source: "..\scripts\Uninstall-RabiRouteReleaseTransaction.ps1"; Flags: dontcopy
Source: "..\scripts\Stop-RabiRouteHostFenced.ps1"; Flags: dontcopy
Source: "..\scripts\Stop-LegacyRabiRouteRuntime.ps1"; Flags: dontcopy
Source: "..\scripts\Migrate-LegacyWearableHealthTask.ps1"; Flags: dontcopy
Source: "..\scripts\Configure-WindowsAutostart.ps1"; Flags: dontcopy

[Icons]
Name: "{group}\RabiRoute"; Filename: "{app}\RabiRouteHost.exe"; WorkingDir: "{app}"
Name: "{group}\卸载 RabiRoute"; Filename: "{uninstallexe}"
Name: "{autodesktop}\RabiRoute"; Filename: "{app}\RabiRouteHost.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\RabiRouteHost.exe"; Description: "启动 RabiRoute"; WorkingDir: "{app}"; Flags: nowait postinstall skipifsilent

[Code]
type
  TReleaseComponent = record
    Id, WizardPath, Title, Archive, Sha256, Dependencies, Probe: String;
    Required: Boolean;
  end;

var
  ReleaseComponents: array of TReleaseComponent;
  ComponentDefaultsRoot: String;
  DownloadPage: TOutputProgressWizardPage;
  AutostartPage: TInputOptionWizardPage;

function IsNewInstall: Boolean;
begin
  Result := not (FileExists(ExpandConstant('{app}\current.json')) and
    FileExists(ExpandConstant('{app}\RabiRouteHost.exe')));
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = AutostartPage.ID) and IsNewInstall;
end;

function PsQuote(Value: String): String;
begin
  Result := '"' + Value + '"';
end;

function OnDownloadProgress(const Url, FileName: String; const Progress, ProgressMax: Int64): Boolean;
begin
  if DownloadPage <> nil then begin
    if ProgressMax > 0 then
      DownloadPage.SetProgress(Progress, ProgressMax)
    else
      DownloadPage.SetProgress(0, 100);
  end;
  Result := True;
end;

function ComponentTarget(const Archive: String): String;
begin
  Result := ExpandConstant('{tmp}\') + Archive;
end;

{ Prefer an archive shipped next to the installer so an offline bundle can carry
  every optional module. Otherwise download it from the matching GitHub Release. }
function AcquireComponent(const DisplayName, Archive, ExpectedSha: String): Boolean;
var
  Local, Target: String;
begin
  Target := ComponentTarget(Archive);
  Local := ExpandConstant('{src}\') + Archive;
  Result := False;
  if FileExists(Local) then begin
    Log(Format('Using the component archive next to the installer: %s', [Local]));
    if CopyFile(Local, Target, False) and (CompareText(GetSHA256OfFile(Target), ExpectedSha) = 0) then begin
      Result := True;
    end else begin
      Log(Format('Local component archive failed its SHA-256 check: %s', [Archive]));
    end;
    exit;
  end;
  DownloadPage.SetText(Format('正在下载 %s', [DisplayName]), '来源：GitHub Releases');
  DownloadPage.SetProgress(0, 100);
  DownloadPage.Show;
  try
    try
      // DownloadTemporaryFile writes to the temp folder under BaseName, which is
      // exactly ComponentTarget(Archive). An exception means transport or hash failure.
      DownloadTemporaryFile(
        'https://github.com/vb2250158/RabiRoute/releases/download/{#ReleaseTag}/' + Archive,
        Archive, ExpectedSha, @OnDownloadProgress);
      Result := True;
    except
      Log(Format('Component download failed: %s (%s)', [Archive, GetExceptionMessage]));
      Result := False;
    end;
  finally
    DownloadPage.Hide;
  end;
end;

procedure AddComponent(const Id, WizardPath, Title, Archive, Sha256, Dependencies, Probe: String; Required: Boolean);
var
  Index: Integer;
begin
  Index := GetArrayLength(ReleaseComponents);
  SetArrayLength(ReleaseComponents, Index + 1);
  ReleaseComponents[Index].Id := Id;
  ReleaseComponents[Index].WizardPath := WizardPath;
  ReleaseComponents[Index].Title := Title;
  ReleaseComponents[Index].Archive := Archive;
  ReleaseComponents[Index].Sha256 := Sha256;
  ReleaseComponents[Index].Dependencies := Dependencies;
  ReleaseComponents[Index].Probe := Probe;
  ReleaseComponents[Index].Required := Required;
end;

function InstalledVersionPath(const InstallRoot: String): String;
var
  Pointer: AnsiString;
  Tail, Relative: String;
  Index, EndQuote: Integer;
begin
  Result := '';
  if not LoadStringFromFile(InstallRoot + '\current.json', Pointer) then exit;
  Tail := String(Pointer);
  Index := Pos('"versionPath"', Tail);
  if Index = 0 then exit;
  Tail := Copy(Tail, Index + Length('"versionPath"'), Length(Tail));
  Index := Pos('"', Tail);
  if Index = 0 then exit;
  Tail := Copy(Tail, Index + 1, Length(Tail));
  EndQuote := Pos('"', Tail);
  Relative := Copy(Tail, 1, EndQuote - 1);
  if Copy(Relative, 1, 9) <> 'versions/' then exit;
  Relative := Copy(Relative, 10, Length(Relative));
  if (Relative = '') or (Relative = '.') or (Relative = '..') then exit;
  for Index := 1 to Length(Relative) do
    if Pos(Relative[Index], 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_') = 0 then exit;
  Result := InstallRoot + '\versions\' + Relative;
end;

procedure SelectInstalledComponents;
var
  InstallRoot, VersionRoot, Probe: String;
  Index: Integer;
begin
  if ExpandConstant('{param:COMPONENTS|}') <> '' then exit;
  if ExpandConstant('{param:LOADINF|}') <> '' then exit;
  InstallRoot := ExpandConstant('{app}');
  if CompareText(ComponentDefaultsRoot, InstallRoot) = 0 then exit;
  ComponentDefaultsRoot := InstallRoot;
  VersionRoot := InstalledVersionPath(InstallRoot);
  if VersionRoot = '' then exit;
  for Index := 0 to GetArrayLength(ReleaseComponents) - 1 do begin
    Probe := ReleaseComponents[Index].Probe;
    if not ReleaseComponents[Index].Required and (Probe <> '') and
        (FileExists(VersionRoot + '\' + Probe) or DirExists(VersionRoot + '\' + Probe)) then
      WizardSelectComponents(ReleaseComponents[Index].WizardPath);
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = wpSelectComponents then SelectInstalledComponents;
end;

procedure ExpandComponentDependencies;
var
  Index: Integer;
begin
  { The generated list is dependency-first. Visit it backwards to include transitive dependencies. }
  for Index := GetArrayLength(ReleaseComponents) - 1 downto 0 do
    if WizardIsComponentSelected(ReleaseComponents[Index].WizardPath) and
        (ReleaseComponents[Index].Dependencies <> '') then
      WizardSelectComponents(ReleaseComponents[Index].Dependencies);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  if CurPageID = wpSelectComponents then ExpandComponentDependencies;
  Result := True;
end;

function AcquireSelectedComponents: Boolean;
var
  Index: Integer;
begin
  Result := False;
  for Index := 0 to GetArrayLength(ReleaseComponents) - 1 do
    if not ReleaseComponents[Index].Required and WizardIsComponentSelected(ReleaseComponents[Index].WizardPath) then
      if not AcquireComponent(ReleaseComponents[Index].Title, ReleaseComponents[Index].Archive, ReleaseComponents[Index].Sha256) then exit;
  Result := True;
end;

procedure ExtractTransactionFiles;
begin
  ExtractTemporaryFile('Install-RabiRouteReleaseTransaction.ps1');
  ExtractTemporaryFile('windows-release-components.json');
  ExtractTemporaryFile('windows-release-component-selection.ps1');
  ExtractTemporaryFile('Uninstall-RabiRouteReleaseTransaction.ps1');
  ExtractTemporaryFile('Stop-RabiRouteHostFenced.ps1');
  ExtractTemporaryFile('Stop-LegacyRabiRouteRuntime.ps1');
  ExtractTemporaryFile('Migrate-LegacyWearableHealthTask.ps1');
  ExtractTemporaryFile('Configure-WindowsAutostart.ps1');
end;

procedure ExtractReleaseArchives;
var
  Index: Integer;
begin
  for Index := 0 to GetArrayLength(ReleaseComponents) - 1 do
    if ReleaseComponents[Index].Required then
      ExtractTemporaryFile(ReleaseComponents[Index].Archive);
end;

function SelectedComponents: String;
var
  Index: Integer;
begin
  Result := '';
  for Index := 0 to GetArrayLength(ReleaseComponents) - 1 do
    if ReleaseComponents[Index].Required or WizardIsComponentSelected(ReleaseComponents[Index].WizardPath) then begin
      if Result <> '' then Result := Result + ',';
      Result := Result + ReleaseComponents[Index].Id;
    end;
end;

function JsonString(Value: String): String;
begin
  StringChangeEx(Value, '\', '\\', True);
  StringChangeEx(Value, '"', '\"', True);
  Result := '"' + Value + '"';
end;

function ComponentArguments: String;
var
  List, ListFile: String;
  Index: Integer;
begin
  List := '[';
  for Index := 0 to GetArrayLength(ReleaseComponents) - 1 do
    if ReleaseComponents[Index].Required or WizardIsComponentSelected(ReleaseComponents[Index].WizardPath) then begin
      if List <> '[' then List := List + ',';
      List := List + JsonString(ComponentTarget(ReleaseComponents[Index].Archive));
    end;
  List := List + ']';
  ListFile := ExpandConstant('{tmp}\component-archives.json');
  if not SaveStringToFile(ListFile, UTF8Encode(List), False) then
    RaiseException('无法保存组件清单。');
  Result := ' -ComponentArchiveJsonFile ' + PsQuote(ListFile);
end;

function RunPowerShell(ScriptName, Arguments: String; var ResultCode: Integer): Boolean;
begin
  ResultCode := -1;
  Result := Exec(
    ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ' +
      PsQuote(ExpandConstant('{tmp}\' + ScriptName)) + ' ' + Arguments,
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
  if not Result then Log(Format('%s failed closed (ResultCode=%d).', [ScriptName, ResultCode]));
end;

function InstallTransaction: Boolean;
var
  AutostartArguments, Arguments: String;
  ResultCode: Integer;
begin
  ExtractTransactionFiles;
  ExtractReleaseArchives;
  if not IsNewInstall and (WizardSilent or (AutostartPage.SelectedValueIndex = 0)) then
    AutostartArguments := ' -PreserveAutostart'
  else if (IsNewInstall and WizardIsTaskSelected('autostart')) or
      (not IsNewInstall and (AutostartPage.SelectedValueIndex = 1)) then
    AutostartArguments := ' -AutostartEnabled true'
  else
    AutostartArguments := ' -AutostartEnabled false';
  Arguments := '-InstallRoot ' + PsQuote(ExpandConstant('{app}')) +
    ' -ExpectedReleaseId ' + PsQuote('{#ReleaseId}') +
    ComponentArguments +
    ' -ComponentsInstalled ' + PsQuote(SelectedComponents) +
    ' -StopHostScript ' + PsQuote(ExpandConstant('{tmp}\Stop-RabiRouteHostFenced.ps1')) +
    ' -LegacyMigrationScript ' + PsQuote(ExpandConstant('{tmp}\Stop-LegacyRabiRouteRuntime.ps1')) +
    ' -LegacyTaskMigrationScript ' + PsQuote(ExpandConstant('{tmp}\Migrate-LegacyWearableHealthTask.ps1')) +
    ' -AutostartScript ' + PsQuote(ExpandConstant('{tmp}\Configure-WindowsAutostart.ps1')) +
    AutostartArguments;
  Result := RunPowerShell('Install-RabiRouteReleaseTransaction.ps1', Arguments, ResultCode);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  SelectInstalledComponents;
  ExpandComponentDependencies;
  if not AcquireSelectedComponents then begin
    Result := '所选组件未能下载或未通过 SHA-256 校验。安装已中止，系统未做任何更改。请检查网络后重试，' +
      '或改用完整离线包（portable ZIP）。';
    exit;
  end;
  if not InstallTransaction then
    Result := 'RabiRoute 候选版本未通过完整性、自检、fenced quit 或原子切换门禁。安装已 fail-closed；原版本指针与 bootstrap 已恢复，请查看安装日志。'
  else Result := '';
end;

function RunUninstallTransaction(PreflightOnly: Boolean): Boolean;
var
  Arguments: String;
  ResultCode: Integer;
begin
  ExtractTransactionFiles;
  Arguments := '-InstallRoot ' + PsQuote(ExpandConstant('{app}')) +
    ' -StopHostScript ' + PsQuote(ExpandConstant('{tmp}\Stop-RabiRouteHostFenced.ps1')) +
    ' -LegacyTaskMigrationScript ' + PsQuote(ExpandConstant('{tmp}\Migrate-LegacyWearableHealthTask.ps1')) +
    ' -AutostartScript ' + PsQuote(ExpandConstant('{tmp}\Configure-WindowsAutostart.ps1'));
  if PreflightOnly then Arguments := Arguments + ' -PreflightOnly';
  Result := RunPowerShell('Uninstall-RabiRouteReleaseTransaction.ps1', Arguments, ResultCode);
end;

function InitializeUninstall(): Boolean;
begin
  Result := RunUninstallTransaction(True);
  if not Result then
    SuppressibleMsgBox('RabiRoute 无法安全验证版本清单或 fenced stop。卸载已中止，现有程序、data、logs 与 foreign 文件均保持原样。', mbError, MB_OK, IDOK);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usUninstall) and not RunUninstallTransaction(False) then
    RaiseException('RabiRoute 仅清单所有权卸载失败；未执行广泛目录删除。');
end;

procedure InitializeWizard;
begin
#include ComponentInitialization
  AutostartPage := CreateInputOptionPage(wpSelectTasks, 'Windows 登录启动',
    '选择更新后的自启设置', '默认保留当前 Windows 登录启动状态。', True, False);
  AutostartPage.Add('保留当前状态');
  AutostartPage.Add('登录 Windows 后启动 RabiRoute');
  AutostartPage.Add('登录 Windows 后不启动 RabiRoute');
  AutostartPage.SelectedValueIndex := 0;
  DownloadPage := CreateOutputProgressPage('获取可选组件', '安装器正在获取你选择的组件，并逐个校验 SHA-256。');
end;
