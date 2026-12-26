#ifndef StageDir
  #error StageDir must refer to a verified build
#endif
#ifndef OutputFolder
  #error OutputFolder is required
#endif
#ifndef MyNotesVersion
  #error MyNotesVersion is required
#endif

[Setup]
AppId=MyNotes.Windows.Desktop
AppName=MyNotes
AppVersion={#MyNotesVersion}
VersionInfoVersion={#MyNotesVersion}
VersionInfoProductName=MyNotes
DefaultDirName={localappdata}\Programs\MyNotes
DefaultGroupName=MyNotes
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
SetupArchitecture=x64
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.22000
OutputDir={#OutputFolder}
OutputBaseFilename=MyNotes-Setup-x64-internal
Compression=lzma2/fast
SolidCompression=yes
CloseApplications=no
RestartApplications=no
; Held while MyNotes is open, also when only its icon near the clock is left: the first by the interface of the
; earlier candidates, the second by this app (tauri-plugin-single-instance names it after the identifier).
AppMutex=MyNotes.Windows.Desktop.Running,io.github.gabrizanni.mynotes.desktop-sim
SetupIconFile=..\..\desktop\src-tauri\icons\icon.ico
UninstallDisplayIcon={app}\desktop\mynotes-desktop.exe
LicenseFile={#StageDir}\LICENSE
; In the language of Windows, without asking.
ShowLanguageDialog=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "it"; MessagesFile: "compiler:Languages\Italian.isl"

[Messages]
en.SetupAppRunningError=MyNotes is open. Closing its window is not enough: right-click its icon near the clock and choose Quit MyNotes.%n%nThen click OK to continue, or Cancel to change nothing.
it.SetupAppRunningError=MyNotes è aperto. Chiudere la finestra non basta: premi con il tasto destro la sua icona vicino all'orologio e scegli Esci da MyNotes.%n%nPoi premi OK per continuare, o Annulla per non cambiare nulla.
en.UninstallAppRunningError=MyNotes is open. Closing its window is not enough: right-click its icon near the clock and choose Quit MyNotes.%n%nThen click OK to continue, or Cancel to change nothing.
it.UninstallAppRunningError=MyNotes è aperto. Chiudere la finestra non basta: premi con il tasto destro la sua icona vicino all'orologio e scegli Esci da MyNotes.%n%nPoi premi OK per continuare, o Annulla per non cambiare nulla.

[CustomMessages]
en.EngineBusy=MyNotes is still transcribing or writing notes, also with its window closed. Wait for it to finish and try again.
it.EngineBusy=MyNotes sta ancora trascrivendo o scrivendo appunti, anche con la finestra chiusa. Aspetta che finisca e riprova.
en.CaptureBusy=MyNotes is recording or saving audio, or another installer is running. Wait for it to finish and try again.
it.CaptureBusy=MyNotes sta registrando o salvando l'audio, oppure è aperta un'altra installazione. Aspetta che finisca e riprova.
en.CaptureNotPaused=Setup could not pause the recorder of MyNotes. Restart Windows and try again.
it.CaptureNotPaused=Il registratore di MyNotes non si è fermato. Riavvia Windows e riprova.
en.CaptureNotRestarted=MyNotes is installed, but its recorder did not start again. Turn it on in the Settings of MyNotes.
it.CaptureNotRestarted=MyNotes è installato, ma il registratore non è ripartito. Accendilo dalle Impostazioni di MyNotes.
en.CaptureNotRemoved=The recorder of MyNotes could not be removed. Restart Windows and try again.
it.CaptureNotRemoved=Il registratore di MyNotes non si è potuto togliere. Riavvia Windows e riprova.

[InstallDelete]
; An update writes over the installed version: without this, what a new version no longer has stays importable,
; the version of the old one stays beside the new, and so does the interface of the earlier candidates.
Type: filesandordirs; Name: "{app}\desktop"
Type: filesandordirs; Name: "{app}\runtime\Lib\site-packages\mynotes"
Type: filesandordirs; Name: "{app}\runtime\Lib\site-packages\*.dist-info"
; Up to 0.5.5 PyAV had x264 and x265 (GPL) here, under names that no later version writes over.
Type: filesandordirs; Name: "{app}\runtime\Lib\site-packages\av"
Type: filesandordirs; Name: "{app}\runtime\Lib\site-packages\av.libs"
Type: filesandordirs; Name: "{app}\licenses"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; Windows shows the notifications of a program only if a Start menu link carries the identifier it sends them with.
Name: "{group}\MyNotes"; Filename: "{app}\desktop\mynotes-desktop.exe"; WorkingDir: "{app}\desktop"; AppUserModelID: "io.github.gabrizanni.mynotes.desktop"

[Run]
Filename: "{app}\desktop\mynotes-desktop.exe"; Description: "{cm:LaunchProgram,MyNotes}"; WorkingDir: "{app}\desktop"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; What Python writes beside its own files. The student's work is in {localappdata}\MyNotes.
Type: filesandordirs; Name: "{app}\runtime"

[Code]
const
  InvalidHandle = -1;

var
  CaptureUpdateHandle: Int64;
  RestartCapture: Boolean;

function OpenCaptureLease(const FileName: String; DesiredAccess, ShareMode: LongWord;
  SecurityAttributes: Int64; CreationDisposition, Flags: LongWord;
  TemplateFile: Int64): Int64;
  external 'CreateFileW@kernel32.dll stdcall';

function CloseCaptureLease(Handle: Int64): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';

function CaptureHome: String;
begin
  Result := ExpandConstant('{localappdata}\MyNotes\Capture');
end;

function AcquireCaptureLease: Boolean;
begin
  Result := CaptureUpdateHandle <> 0;
  if Result then
    Exit;
  if not ForceDirectories(CaptureHome) then
    Exit;
  { Share mode 0 excludes both existing and future Capture file handles.
    Keep the handle open until the installer finishes replacing the files. }
  CaptureUpdateHandle := OpenCaptureLease(CaptureHome + '\update.lock',
    $40000000, 0, 0, 4, $80, 0);
  if CaptureUpdateHandle = InvalidHandle then
    CaptureUpdateHandle := 0;
  Result := CaptureUpdateHandle <> 0;
end;

procedure ReleaseCaptureLease;
begin
  if CaptureUpdateHandle <> 0 then
  begin
    CloseCaptureLease(CaptureUpdateHandle);
    CaptureUpdateHandle := 0;
  end;
end;

function MaintainCapture(const Action: String; var State: String): Boolean;
var
  Python, CaptureExecutable, Params: String;
  ExitCode: Integer;
  Output: TExecOutput;
begin
  Python := ExpandConstant('{app}\runtime\python.exe');
  CaptureExecutable := ExpandConstant('{app}\capture\MyNotes.Capture.exe');
  Params := '-I -m mynotes.capture_windows maintenance ' + Action +
    ' --capture-exe "' + CaptureExecutable + '" --capture-home "' + CaptureHome + '"';
  State := '';
  Result := ExecAndCaptureOutput(Python, Params, ExpandConstant('{app}'),
    SW_HIDE, ewWaitUntilTerminated, ExitCode, Output);
  if not Result then
    Exit;
  if GetArrayLength(Output.StdOut) = 1 then
    State := Trim(Output.StdOut[0]);
  Result := ExitCode = 0;
end;

{ Windows never opens a running program for writing. Transcriptions and notes go on when the
  window is closed: replacing their Python halfway would leave an installation that does not start. }
function EngineIsRunning: Boolean;
var
  Python: String;
  Handle: Int64;
begin
  Python := ExpandConstant('{app}\runtime\python.exe');
  Result := FileExists(Python);
  if not Result then
    Exit;
  Handle := OpenCaptureLease(Python, $40000000, 7, 0, 3, $80, 0);
  Result := Handle = InvalidHandle;
  if not Result then
    CloseCaptureLease(Handle);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  State: String;
begin
  Result := '';
  if not AcquireCaptureLease then
  begin
    Result := CustomMessage('CaptureBusy');
    Exit;
  end;
  if FileExists(ExpandConstant('{app}\runtime\python.exe')) and not RestartCapture then
  begin
    if not MaintainCapture('quiesce', State) or
      ((State <> 'ENABLED') and (State <> 'DISABLED') and (State <> 'ABSENT')) then
    begin
      ReleaseCaptureLease;
      Result := CustomMessage('CaptureNotPaused');
      Exit;
    end;
    RestartCapture := State = 'ENABLED';
  end;
  if EngineIsRunning then
  begin
    ReleaseCaptureLease;
    Result := CustomMessage('EngineBusy');
  end;
end;

procedure EndCaptureUpdate;
var
  State: String;
  Restart: Boolean;
begin
  ReleaseCaptureLease;
  Restart := RestartCapture;
  RestartCapture := False;
  if Restart and not MaintainCapture('resume', State) then
    RaiseException(CustomMessage('CaptureNotRestarted'));
end;

{ As soon as the files are in place: the last page can stay open for hours, and the app starts from it. }
procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
    EndCaptureUpdate;
end;

procedure DeinitializeSetup;
begin
  EndCaptureUpdate;
end;

function InitializeUninstall: Boolean;
begin
  Result := not EngineIsRunning;
  if not Result then
    SuppressibleMsgBox(CustomMessage('EngineBusy'), mbError, MB_OK, IDOK);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  State: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    if not AcquireCaptureLease then
      RaiseException(CustomMessage('CaptureBusy'));
    if not MaintainCapture('remove', State) then
      RaiseException(CustomMessage('CaptureNotRemoved'));
  end;
end;

procedure DeinitializeUninstall;
begin
  ReleaseCaptureLease;
end;
