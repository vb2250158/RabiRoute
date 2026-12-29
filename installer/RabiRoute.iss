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

; Compile the same policy into Setup and its uninstaller.
#ifdef RespectPowerShellExecutionPolicy
  #define ShellPolicyArgs ""
  #define TransactionPolicyArgs " -RespectPowerShellExecutionPolicy"
#else
  #define ShellPolicyArgs " -ExecutionPolicy Bypass"
  #define TransactionPolicyArgs ""
#endif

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
DisableStartupPrompt=yes
DisableWelcomePage=yes
DisableDirPage=no
DisableReadyPage=yes
DirExistsWarning=no
SetupLogging=yes
UsePreviousSetupType=no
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

[Messages]
ButtonBack=上一步
ButtonNext=下一步
ButtonInstall=开始安装
ButtonFinish=完成
ButtonCancel=取消
ButtonYes=是
ButtonNo=否
ButtonWizardBrowse=浏览…
ConfirmTitle=确认
WizardSelectDir=选择安装位置
SelectDirDesc=选择 RabiRoute 的安装文件夹
SelectDirLabel3=安装位置
SelectDirBrowseLabel=点击「浏览」选择文件夹，或直接输入安装位置。
WizardSelectComponents=选择模块
SelectComponentsDesc=选择需要安装的模块
SelectComponentsLabel2=选好后点击「开始安装」。
WizardPreparing=正在安装
PreparingDesc=正在准备 RabiRoute，请稍候。
WizardInstalling=正在安装
InstallingLabel=正在完成安装，请稍候。
FinishedHeadingLabel=安装成功
FinishedLabel=RabiRoute 已经可以使用。
FinishedLabelNoIcons=RabiRoute 已经可以使用。
CannotContinue=点击「取消」关闭安装程序。

[Types]
Name: "base"; Description: "推荐安装"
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

[Code]
type
  TReleaseComponent = record
    Id, WizardPath, Title, Archive, Sha256, Dependencies, Probe: String;
    Required: Boolean;
  end;

var
  ReleaseComponents: array of TReleaseComponent;
  ComponentDefaultsRoot: String;
  InstallProgressPage: TOutputMarqueeProgressWizardPage;
  InstallModePage: TInputOptionWizardPage;
  RecommendedInstallDir: String;
  DefaultComponentSelection: String;

function HasExplicitComponents: Boolean;
begin
  Result := (ExpandConstant('{param:COMPONENTS|}') <> '') or
    (ExpandConstant('{param:LOADINF|}') <> '') or
    (ExpandConstant('{param:TYPE|}') <> '');
end;

function IsNewInstall: Boolean;
begin
  Result := not (FileExists(ExpandConstant('{app}\current.json')) and
    FileExists(ExpandConstant('{app}\RabiRouteHost.exe')));
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = wpSelectTasks) or
    ((PageID in [wpSelectDir, wpSelectComponents]) and
      (WizardSilent or (InstallModePage.SelectedValueIndex = 0)));
end;

procedure CancelButtonClick(CurPageID: Integer; var Cancel, Confirm: Boolean);
begin
  Confirm := False;
end;

function PsQuote(Value: String): String;
begin
  Result := '"' + Value + '"';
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
  Attempt: Integer;
begin
  Log(Format('Preparing module %s (%s).', [DisplayName, Archive]));
  Target := ComponentTarget(Archive);
  Local := ExpandConstant('{src}\') + Archive;
  Result := False;
  if FileExists(Local) then begin
    Log(Format('Using the component archive next to the installer: %s', [Local]));
    try
      if CopyFile(Local, Target, False) and (CompareText(GetSHA256OfFile(Target), ExpectedSha) = 0) then begin
        Result := True;
        exit;
      end;
      Log(Format('Local component archive could not be copied or verified: %s', [Archive]));
    except
      Log(Format('Local component archive failed: %s (%s)', [Archive, GetExceptionMessage]));
    end;
  end;
  for Attempt := 1 to 3 do begin
    DeleteFile(Target);
    try
      DownloadTemporaryFile(
        'https://github.com/vb2250158/RabiRoute/releases/download/{#ReleaseTag}/' + Archive,
        Archive, ExpectedSha, nil);
      Result := True;
      exit;
    except
      Log(Format('Component download attempt %d failed: %s (%s)', [Attempt, Archive, GetExceptionMessage]));
    end;
    if Attempt < 3 then Sleep(500 * Attempt);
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
  if HasExplicitComponents then exit;
  InstallRoot := ExpandConstant('{app}');
  if CompareText(ComponentDefaultsRoot, InstallRoot) = 0 then exit;
  ComponentDefaultsRoot := InstallRoot;
  for Index := GetArrayLength(ReleaseComponents) - 1 downto 0 do
    if not ReleaseComponents[Index].Required then
      WizardSelectComponents('!' + ReleaseComponents[Index].WizardPath);
  WizardSelectComponents(DefaultComponentSelection);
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
  if CurPageID = InstallModePage.ID then begin
    if InstallModePage.SelectedValueIndex = 0 then
      WizardForm.NextButton.Caption := SetupMessage(msgButtonInstall)
    else
      WizardForm.NextButton.Caption := SetupMessage(msgButtonNext);
  end else if (CurPageID = wpSelectComponents) or (CurPageID = wpReady) then begin
    if CurPageID = wpSelectComponents then SelectInstalledComponents;
    WizardForm.NextButton.Caption := SetupMessage(msgButtonInstall);
  end;
end;

procedure InstallModeChanged(Sender: TObject);
begin
  CurPageChanged(InstallModePage.ID);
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
  Result := True;
  if WizardSilent then exit;
  if (CurPageID = InstallModePage.ID) and (InstallModePage.SelectedValueIndex = 0) then begin
    WizardForm.DirEdit.Text := RecommendedInstallDir;
    ComponentDefaultsRoot := '';
  end;
  if (CurPageID = wpSelectDir) and DirExists(WizardDirValue) then
    Result := MsgBox('这个文件夹已存在：' + #13#10 + WizardDirValue + #13#10#13#10 +
      '要继续安装并覆盖其中的 RabiRoute 程序文件吗？',
      mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES;
  if CurPageID = wpSelectComponents then ExpandComponentDependencies;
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
  Result := ExecAndLogOutput(
    ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive{#ShellPolicyArgs} -File ' +
      PsQuote(ExpandConstant('{tmp}\' + ScriptName)) + ' ' + Arguments + '{#TransactionPolicyArgs}',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode, nil) and (ResultCode = 0);
  if not Result then Log(Format('%s failed closed (ResultCode=%d).', [ScriptName, ResultCode]));
end;

function InstallTransaction(var FailureMessage: String): Boolean;
var
  AutostartArguments, Arguments: String;
  ResultCode: Integer;
begin
  ExtractTransactionFiles;
  ExtractReleaseArchives;
  if not IsNewInstall then
    AutostartArguments := ' -PreserveAutostart'
  else if WizardIsTaskSelected('autostart') then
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
  if WizardSilent and (ExpandConstant('{param:RABIUPDATE|}') = '1') then
    Arguments := Arguments + ' -ReuseVerifiedRelease';
#ifdef RespectPowerShellExecutionPolicy
  FailureMessage := '受管安装未完成。请查看安装日志，核对 Windows PowerShell 执行策略和原事务状态。';
#endif
  Result := RunPowerShell('Install-RabiRouteReleaseTransaction.ps1', Arguments, ResultCode);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '暂时无法完成安装，请稍后重试。';
  if not WizardSilent then InstallProgressPage.Show;
  try
    try
      SelectInstalledComponents;
      ExpandComponentDependencies;
      if not AcquireSelectedComponents then exit;
      if InstallTransaction(Result) then Result := '';
    except
      Log('Installation stopped: ' + GetExceptionMessage);
    end;
  finally
    if not WizardSilent then InstallProgressPage.Hide;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
begin
  if (CurStep = ssDone) and not WizardSilent then
    if not Exec(ExpandConstant('{app}\RabiRouteHost.exe'), '--command activate',
      ExpandConstant('{app}'), SW_SHOWNORMAL, ewNoWait, ResultCode) then
      Log(Format('Could not launch RabiRoute after Setup completed (ResultCode=%d).', [ResultCode]));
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
  RecommendedInstallDir := WizardDirValue;
  DefaultComponentSelection := WizardSelectedComponents(False);
  WizardForm.ComponentsList.Height := WizardForm.ComponentsList.Height +
    WizardForm.ComponentsList.Top - WizardForm.TypesCombo.Top;
  WizardForm.ComponentsList.Top := WizardForm.TypesCombo.Top;
  WizardForm.TypesCombo.Visible := False;
  InstallModePage := CreateInputOptionPage(wpWelcome, '安装 RabiRoute',
    '选择安装方式', '', True, False);
  InstallModePage.Add('推荐安装（使用默认位置和模块）');
  InstallModePage.Add('自定义安装（选择位置和模块）');
  InstallModePage.SelectedValueIndex := 0;
  InstallModePage.CheckListBox.OnClickCheck := @InstallModeChanged;
  InstallProgressPage := CreateOutputMarqueeProgressPage('正在安装 RabiRoute', '请稍候。');
  InstallProgressPage.Animate;
end;
