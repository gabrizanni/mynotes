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
Compression=lzma2/ultra64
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
en.EngineBusy=MyNotes is still transcribing, writing notes or downloading, also with its window closed. Wait for it to finish and try again.
it.EngineBusy=MyNotes sta ancora trascrivendo, scrivendo appunti o scaricando, anche con la finestra chiusa. Aspetta che finisca e riprova.
en.CaptureBusy=MyNotes is recording or saving audio, or another installer is running. Wait for it to finish and try again.
it.CaptureBusy=MyNotes sta registrando o salvando l'audio, oppure è aperta un'altra installazione. Aspetta che finisca e riprova.
en.CaptureNotPaused=Setup could not pause the recorder of MyNotes. Restart Windows and try again.
it.CaptureNotPaused=Il registratore di MyNotes non si è fermato. Riavvia Windows e riprova.
en.CaptureNotRestarted=MyNotes is installed, but its recorder did not start again. Turn it on in the Settings of MyNotes.
it.CaptureNotRestarted=MyNotes è installato, ma il registratore non è ripartito. Accendilo dalle Impostazioni di MyNotes.
en.CaptureNotRemoved=The recorder of MyNotes could not be removed. Restart Windows and try again.
it.CaptureNotRemoved=Il registratore di MyNotes non si è potuto togliere. Riavvia Windows e riprova.

[InstallDelete]
; An update writes over the installed version: without this, what a new version no longer has stays importable and
; keeps its room, the version of the old one stays beside the new, and so does the interface of the earlier candidates.
Type: filesandordirs; Name: "{app}\desktop"
Type: filesandordirs; Name: "{app}\runtime"
Type: filesandordirs; Name: "{app}\licenses"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; Windows shows the notifications of a program only if a Start menu link carries the identifier it sends them with.
Name: "{group}\MyNotes"; Filename: "{app}\desktop\mynotes-desktop.exe"; WorkingDir: "{app}\desktop"; AppUserModelID: "io.github.gabrizanni.mynotes.desktop"

[Run]
Filename: "{app}\desktop\mynotes-desktop.exe"; Description: "{cm:LaunchProgram,MyNotes}"; WorkingDir: "{app}\desktop"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; What Python writes beside its own files.
Type: filesandordirs; Name: "{app}\runtime"
; What MyNotes downloaded. All the rest of {localappdata}\MyNotes is the student's work, and stays.
Type: filesandordirs; Name: "{localappdata}\MyNotes\office"
Type: filesandordirs; Name: "{localappdata}\MyNotes\downloads"
Type: files; Name: "{localappdata}\MyNotes\speech-models\whisper.cpp\ggml-large-v3-turbo.bin"
Type: files; Name: "{localappdata}\MyNotes\speech-models\whisper.cpp\ggml-large-v3-turbo.download"
Type: files; Name: "{localappdata}\MyNotes\speech-models\whisper.cpp\download.lock"
Type: dirifempty; Name: "{localappdata}\MyNotes\speech-models\whisper.cpp"
Type: dirifempty; Name: "{localappdata}\MyNotes\speech-models"
Type: files; Name: "{localappdata}\MyNotes\checks\word-renderer.json"
Type: files; Name: "{localappdata}\MyNotes\checks\whispercpp.json"
Type: dirifempty; Name: "{localappdata}\MyNotes\checks"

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

{ Windows never opens a running program for writing. Transcriptions, notes and downloads go on when the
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

{ Until 0.5.5 LibreOffice was one of the installed files. Now it is with what MyNotes downloads (windows_office.py):
  moved there, it is not downloaded again. If Windows does not let it move, MyNotes still finds it where it is. }
procedure MoveOffice;
var
  Old, Office, Menus: String;
  Found: TFindRec;
begin
  Old := ExpandConstant('{app}\office');
  Office := ExpandConstant('{localappdata}\MyNotes\office');
  if not DirExists(Old) then
    Exit;
  if FileExists(Office + '\program\soffice.com') then
  begin
    DelTree(Old, True, True, True);
    Exit;
  end;
  DelTree(Office, True, True, True);
  if ForceDirectories(ExtractFileDir(Office)) and RenameFile(Old, Office) then
  begin
    { Half of its size, which MyNotes never uses: the same that it leaves out of a download. }
    DelTree(Office + '\share\extensions', True, True, True);
    DelTree(Office + '\help', True, True, True);
    DelTree(Office + '\readmes', True, True, True);
    { The menus in every language. In "common" there is the font of its bullets and formulas. }
    Menus := Office + '\program\resource\';
    if FindFirst(Menus + '*', Found) then
    try
      repeat
        if (Found.Name <> '.') and (Found.Name <> '..') and (Found.Name <> 'common') then
          DelTree(Menus + Found.Name, True, True, True);
      until not FindNext(Found);
    finally
      FindClose(Found);
    end;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then
    MoveOffice;
  { As soon as the files are in place: the last page can stay open for hours, and the app starts from it. }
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
