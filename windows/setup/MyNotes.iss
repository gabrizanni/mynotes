#ifndef StageDir
  #error StageDir must refer to a verified build
#endif
#ifndef OutputFolder
  #error OutputFolder is required
#endif
#ifndef MyNotesVersion
  #error MyNotesVersion is required
#endif
#ifndef WizardFolder
  #error WizardFolder is required: wizard.py makes it
#endif
#ifndef InstalledMB
  #error InstalledMB is required: what the installed files take, in MB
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
; Three pages: what happens, how far it is, done. The first has its own button to install.
DisableWelcomePage=no
DisableReadyPage=yes
; An update removes the old version first: stopped halfway, no MyNotes would start.
AllowCancelDuringInstall=no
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
; In the language of Windows, without asking.
ShowLanguageDialog=no
; The window of the app: its sidebar and its paper, light or dark as Windows is (wizard.py).
WizardStyle=modern dynamic windows11 excludelightcontrols hidebevels
WizardBackImageFile={#WizardFolder}\light-*.png
WizardBackImageFileDynamicDark={#WizardFolder}\dark-*.png
WizardBackColor=#fcfbf5
WizardBackColorDynamicDark=#171614
WizardImageFile=
WizardImageFileDynamicDark=
WizardSmallImageFile=
WizardSmallImageFileDynamicDark=

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "it"; MessagesFile: "compiler:Languages\Italian.isl"

[Messages]
en.SetupAppRunningError=MyNotes is open. Closing its window is not enough: right-click its icon near the clock and choose Quit MyNotes.%n%nThen click OK to continue, or Cancel to change nothing.
it.SetupAppRunningError=MyNotes è aperto. Chiudere la finestra non basta: premi con il tasto destro la sua icona vicino all'orologio e scegli Esci da MyNotes.%n%nPoi premi OK per continuare, o Annulla per non cambiare nulla.
en.UninstallAppRunningError=MyNotes is open. Closing its window is not enough: right-click its icon near the clock and choose Quit MyNotes.%n%nThen click OK to continue, or Cancel to change nothing.
it.UninstallAppRunningError=MyNotes è aperto. Chiudere la finestra non basta: premi con il tasto destro la sua icona vicino all'orologio e scegli Esci da MyNotes.%n%nPoi premi OK per continuare, o Annulla per non cambiare nulla.
en.SetupAppTitle=MyNotes Setup
it.SetupAppTitle=Installazione di MyNotes
en.SetupWindowTitle=%1 Setup
it.SetupWindowTitle=Installazione di %1
en.ExitSetupTitle=Leave the installation
it.ExitSetupTitle=Esci dall'installazione
en.ExitSetupMessage=Nothing has changed on your computer. You can open this installer again whenever you want.%n%nDo you want to leave?
it.ExitSetupMessage=Sul computer non è cambiato nulla. Puoi riaprire questo installer quando vuoi.%n%nVuoi uscire?
en.WinVersionTooLowError=MyNotes needs Windows 11: this computer has an older Windows.
it.WinVersionTooLowError=MyNotes funziona con Windows 11: su questo computer c'è un Windows più vecchio.
en.OnlyOnTheseArchitectures=MyNotes needs a computer with an Intel or AMD processor. It does not work yet on this one.
it.OnlyOnTheseArchitectures=MyNotes funziona sui computer con processore Intel o AMD. Su questo non funziona ancora.
en.DiskSpaceWarning=The disk is almost full: MyNotes does not fit. Free some space, then open this installer again.%n%nDo you want to try anyway?
it.DiskSpaceWarning=Il disco è quasi pieno: MyNotes non ci sta. Libera un po' di spazio e riapri questo installer.%n%nVuoi provare lo stesso?
en.WizardPreparing=One moment
it.WizardPreparing=Un momento
en.PreparingDesc=MyNotes checks that nothing is at work.
it.PreparingDesc=Controllo che MyNotes non stia lavorando.
en.CannotContinue=Click Cancel to leave.
it.CannotContinue=Premi Annulla per uscire.
en.StatusCreateDirs=Preparing the folders…
it.StatusCreateDirs=Preparo le cartelle…
en.StatusExtractFiles=Copying the files…
it.StatusExtractFiles=Copio i file…
en.StatusCreateIcons=Adding MyNotes to the Start menu…
it.StatusCreateIcons=Aggiungo MyNotes al menu Start…
en.StatusSavingUninstall=Almost done…
it.StatusSavingUninstall=Ho quasi finito…
en.StatusRunProgram=Almost done…
it.StatusRunProgram=Ho quasi finito…
en.SetupAborted=The installation did not finish.%n%nOpen this installer again: your courses, recordings and Word files are still there.
it.SetupAborted=L'installazione non è finita.%n%nRiapri questo installer: corsi, registrazioni e file Word sono sempre lì.
en.UninstallAppFullTitle=Uninstall %1
it.UninstallAppFullTitle=Disinstalla %1
en.ConfirmUninstall=Do you want to uninstall MyNotes?%n%nYour courses, recordings and Word files stay on this computer. The app goes away, with the speech model and the LibreOffice that it downloaded.
it.ConfirmUninstall=Vuoi disinstallare MyNotes?%n%nCorsi, registrazioni e file Word restano su questo computer. Si toglie l'app, con il modello vocale e il LibreOffice che ha scaricato.
en.WizardUninstalling=Uninstalling MyNotes
it.WizardUninstalling=Disinstallo MyNotes
en.UninstallStatusLabel=Your courses, recordings and Word files stay where they are.
it.UninstallStatusLabel=Corsi, registrazioni e file Word restano dove sono.
en.StatusUninstalling=Removing the app…
it.StatusUninstalling=Tolgo l'app…
en.UninstalledAll=MyNotes has been uninstalled.%n%nYour courses, recordings and Word files are still on this computer.
it.UninstalledAll=MyNotes è stato disinstallato.%n%nCorsi, registrazioni e file Word sono ancora su questo computer.
en.UninstalledMost=MyNotes has been uninstalled, but Windows kept a few of its files. They do no harm.%n%nYour courses, recordings and Word files are still on this computer.
it.UninstalledMost=MyNotes è stato disinstallato, ma Windows ha tenuto qualche suo file: non dà fastidio.%n%nCorsi, registrazioni e file Word sono ancora su questo computer.

[CustomMessages]
en.InstallTitle=Install MyNotes
it.InstallTitle=Installa MyNotes
en.InstallIntro=It records your lectures and turns them into Word notes.
it.InstallIntro=Registra le lezioni e le trasforma in appunti in Word.
en.NowTitle=Now
it.NowTitle=Adesso
en.NowText=The app, only for your Windows account: about %1 MB.
it.NowText=L'app, solo per il tuo account di Windows: circa %1 MB.
en.LaterTitle=The first time you open it
it.LaterTitle=La prima volta che lo apri
en.LaterText=MyNotes downloads about 2 GB, once: they turn speech into text and check your Word files. You need the internet, better with Wi-Fi, and about 5 GB of free space.
it.LaterText=MyNotes scarica circa 2 GB, una volta sola: servono a trascrivere le lezioni e a controllare i Word. Ci vogliono internet, meglio in Wi-Fi, e circa 5 GB liberi sul disco.
en.DesktopIcon=Put an icon on the &desktop
it.DesktopIcon=Metti un'icona sul &desktop
en.Licenses=Free and open source: by installing it you accept its <a>licenses</a>.
it.Licenses=Gratuito e open source: installandolo ne accetti le <a>licenze</a>.
en.InstallButton=&Install
it.InstallButton=&Installa
en.UpdateTitle=Update MyNotes
it.UpdateTitle=Aggiorna MyNotes
en.UpdateIntro=You have version %1. This is version %2.
it.UpdateIntro=Hai la versione %1. Questa è la %2.
en.RepairTitle=Install MyNotes again
it.RepairTitle=Reinstalla MyNotes
en.RepairIntro=Version %1 is already on this computer. Installing it again puts back any part that is missing.
it.RepairIntro=La versione %1 è già su questo computer. Reinstallarla rimette a posto le parti che mancano.
en.KeepTitle=Your work stays as it is
it.KeepTitle=Il tuo lavoro resta com'è
en.KeepText=Courses, recordings, Word files and settings do not change.
it.KeepText=Corsi, registrazioni, file Word e impostazioni non cambiano.
en.UpdateButton=&Update
it.UpdateButton=&Aggiorna
en.InstallingTitle=Installing MyNotes
it.InstallingTitle=Installo MyNotes
en.UpdatingTitle=Updating MyNotes
it.UpdatingTitle=Aggiorno MyNotes
en.InstallingText=It takes a minute or two.
it.InstallingText=Ci vuole un minuto o due.
en.InstalledTitle=MyNotes is installed
it.InstalledTitle=MyNotes è installato
en.InstalledText=The first time, it asks a few questions and downloads about 2 GB: you need the internet. Leave it open until it has finished.%n%nYou will find MyNotes in the Start menu.
it.InstalledText=La prima volta ti fa qualche domanda e scarica circa 2 GB: serve internet. Lascialo aperto finché non ha finito.%n%nTrovi MyNotes nel menu Start.
en.UpdatedTitle=MyNotes is up to date
it.UpdatedTitle=MyNotes è aggiornato
en.UpdatedText=You now have version %1. Your courses, recordings and Word files are where you left them.
it.UpdatedText=Ora hai la versione %1. Corsi, registrazioni e file Word sono dove li hai lasciati.
en.OpenNow=Open MyNotes
it.OpenNow=Apri MyNotes
en.AlreadyOpen=This installer is already open. Look for its window.
it.AlreadyOpen=Questo installer è già aperto. Cerca la sua finestra.
en.AppOpenTitle=MyNotes is open
it.AppOpenTitle=MyNotes è aperto
en.AppOpen=It has to be closed to go on. Transcriptions, notes and downloads already started are not lost.
it.AppOpen=Per continuare va chiuso. Trascrizioni, appunti e download già iniziati non si perdono.
en.CloseApp=Close MyNotes and continue
it.CloseApp=Chiudi MyNotes e continua
en.AppStillOpen=MyNotes did not close. Right-click its icon near the clock and choose Quit MyNotes, then try again.
it.AppStillOpen=MyNotes non si è chiuso. Premi con il tasto destro la sua icona vicino all'orologio, scegli Esci da MyNotes e poi riprova.
en.NotYetTitle=Not just yet
it.NotYetTitle=Ancora un momento
en.TryAgain=Try again
it.TryAgain=Riprova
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
; First, because the wizard needs them before the installation: the font of its titles (EB Garamond, OFL) and the licenses.
Source: "{#WizardFolder}\EBGaramond-Medium.ttf"; Flags: dontcopy
Source: "{#WizardFolder}\licenses.txt"; Flags: dontcopy
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
; Windows shows the notifications of a program only if a Start menu link carries the identifier it sends them with.
Name: "{group}\MyNotes"; Filename: "{app}\desktop\mynotes-desktop.exe"; WorkingDir: "{app}\desktop"; AppUserModelID: "io.github.gabrizanni.mynotes.desktop"
Name: "{userdesktop}\MyNotes"; Filename: "{app}\desktop\mynotes-desktop.exe"; WorkingDir: "{app}\desktop"; AppUserModelID: "io.github.gabrizanni.mynotes.desktop"; Check: WantsDesktopIcon

[Run]
Filename: "{app}\desktop\mynotes-desktop.exe"; Description: "{cm:OpenNow}"; WorkingDir: "{app}\desktop"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; What Python writes beside its own files.
Type: filesandordirs; Name: "{app}\runtime"
; What MyNotes downloaded. All the rest of {localappdata}\MyNotes is the student's work, and stays.
Type: filesandordirs; Name: "{localappdata}\MyNotes\office"
Type: filesandordirs; Name: "{localappdata}\MyNotes\downloads"
Type: filesandordirs; Name: "{localappdata}\MyNotes\updates"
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
  SetupIsOpen = 'MyNotes.Windows.Setup';
  WM_ENDSESSION = $16;
  ENDSESSION_CLOSEAPP = 1;
  LM_SETITEM = $702;

type
  TLinkItem = record  { LITEM of commctrl.h }
    Mask: LongWord;
    Link: Integer;
    State, StateMask: LongWord;
    Id: array[0..47] of Char;
    Url: array[0..2083] of Char;
  end;

var
  CaptureUpdateHandle: Int64;
  RestartCapture, Prepared, TitleFont: Boolean;
  OldVersion, AppFolder: String;
  DesktopIcon: TNewCheckBox;
  Licenses: TNewLinkLabel;

function OpenCaptureLease(const FileName: String; DesiredAccess, ShareMode: LongWord;
  SecurityAttributes: Int64; CreationDisposition, Flags: LongWord;
  TemplateFile: Int64): Int64;
  external 'CreateFileW@kernel32.dll stdcall';

function CloseCaptureLease(Handle: Int64): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';

function FindNextWindow(Parent, After: HWND; ClassName: String; Title: NativeInt): HWND;
  external 'FindWindowExW@user32.dll stdcall';

function ProcessOfWindow(Window: HWND; var Process: LongWord): LongWord;
  external 'GetWindowThreadProcessId@user32.dll stdcall';

function SetLinkItem(Window: HWND; Message: LongWord; W: WPARAM; var Item: TLinkItem): LRESULT;
  external 'SendMessageW@user32.dll stdcall';

function AddPrivateFont(FileName: String; Flags: LongWord; Reserved: NativeInt): Integer;
  external 'AddFontResourceExW@gdi32.dll stdcall';

function RemovePrivateFont(FileName: String; Flags: LongWord; Reserved: NativeInt): Boolean;
  external 'RemoveFontResourceExW@gdi32.dll stdcall';

{ The constant "app" has no value yet on the first page, and the wizard is gone when Setup ends. }
function Installed(const Name: String): String;
begin
  if IsUninstaller then
    Result := ExpandConstant('{app}\') + Name
  else
    Result := AddBackslash(AppFolder) + Name;
end;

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
  Python := Installed('runtime\python.exe');
  CaptureExecutable := Installed('capture\MyNotes.Capture.exe');
  Params := '-I -m mynotes.capture_windows maintenance ' + Action +
    ' --capture-exe "' + CaptureExecutable + '" --capture-home "' + CaptureHome + '"';
  State := '';
  Result := ExecAndCaptureOutput(Python, Params, Installed(''),
    SW_HIDE, ewWaitUntilTerminated, ExitCode, Output);
  if not Result then
    Exit;
  if GetArrayLength(Output.StdOut) = 1 then
    State := Trim(Output.StdOut[0]);
  Result := ExitCode = 0;
end;

{ Windows never opens a running program for writing. Transcriptions, notes and downloads go on when the
  window is closed: replacing their Python halfway would leave an installation that does not start. }
function IsRunning(const Name: String): Boolean;
var
  Handle: Int64;
begin
  Result := FileExists(Installed(Name));
  if not Result then
    Exit;
  Handle := OpenCaptureLease(Installed(Name), $40000000, 7, 0, 3, $80, 0);
  Result := Handle = InvalidHandle;
  if not Result then
    CloseCaptureLease(Handle);
end;

{ An app that was closed just now takes some seconds to stop its engine. }
function EngineIsRunning: Boolean;
var
  Tenths: Integer;
begin
  for Tenths := 1 to 100 do
  begin
    Result := IsRunning('runtime\python.exe') or IsRunning('desktop\mynotes-desktop.exe');
    if not Result then
      Exit;
    Sleep(100);
  end;
end;

function MyNotesIsOpen: Boolean;
begin
  Result := CheckForMutexes('{#SetupSetting("AppMutex")}');
end;

{ What Windows tells an app before an update: it saves, stops its engine and ends. The app has a window that no one
  sees, the one that listens to a second start: it gives its process, and the window that hears this message. }
function AskAppToClose: Boolean;
var
  Window: HWND;
  App, Owner: LongWord;
  Tenths: Integer;
begin
  Window := FindWindowByClassName('io.github.gabrizanni.mynotes.desktop-sic');
  if Window <> 0 then
  begin
    ProcessOfWindow(Window, App);
    Window := FindNextWindow(0, 0, 'Tao Thread Event Target', 0);
    while Window <> 0 do
    begin
      ProcessOfWindow(Window, Owner);
      if Owner = App then
        PostMessage(Window, WM_ENDSESSION, 1, ENDSESSION_CLOSEAPP);
      Window := FindNextWindow(0, Window, 'Tao Thread Event Target', 0);
    end;
    for Tenths := 1 to 150 do
      if MyNotesIsOpen then
        Sleep(100);
  end;
  Result := not MyNotesIsOpen;
end;

{ Nothing closes the app without a yes; if it does not close, the student is told how to. }
function MyNotesClosed: Boolean;
var
  Text, Button: String;
begin
  Text := CustomMessage('AppOpen');
  Button := CustomMessage('CloseApp');
  Result := True;
  while Result and MyNotesIsOpen do
  begin
    Result := TaskDialogMsgBox(CustomMessage('AppOpenTitle'), Text, mbInformation, MB_OKCANCEL, [Button], 0) = IDOK;
    if Result and not AskAppToClose then
    begin
      Text := CustomMessage('AppStillOpen');
      Button := CustomMessage('TryAgain');
    end;
  end;
end;

function TryAgain(const Problem: String): Boolean;
begin
  Result := TaskDialogMsgBox(CustomMessage('NotYetTitle'), Problem, mbInformation, MB_RETRYCANCEL, [CustomMessage('TryAgain')], 0) = IDRETRY;
end;

function CaptureResumed: Boolean;
var
  State: String;
  Restart: Boolean;
begin
  ReleaseCaptureLease;
  Restart := RestartCapture;
  RestartCapture := False;
  Result := not Restart or MaintainCapture('resume', State);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  State: String;
begin
  Result := '';
  if Prepared then
    Exit;
  if not AcquireCaptureLease then
  begin
    Result := CustomMessage('CaptureBusy');
    Exit;
  end;
  if FileExists(Installed('runtime\python.exe')) and not RestartCapture then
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
  Prepared := not EngineIsRunning;
  if not Prepared then
  begin
    Result := CustomMessage('EngineBusy');
    { The next lecture is recorded also if this window stays open for hours. }
    if not CaptureResumed then
      Result := Result + #13#10#13#10 + CustomMessage('CaptureNotRestarted');
  end;
end;

function StartButton: String;
begin
  if (OldVersion = '') or (OldVersion = '{#MyNotesVersion}') then
    Result := CustomMessage('InstallButton')
  else
    Result := CustomMessage('UpdateButton');
end;

{ The same checks as soon as the button is pressed: here the student can try again. }
function NextButtonClick(CurPageID: Integer): Boolean;
var
  Problem: String;
  Restart: Boolean;
begin
  Result := True;
  if (CurPageID <> wpWelcome) or WizardSilent then
    Exit;
  repeat
    Result := MyNotesClosed;
    if not Result then
      Exit;
    WizardForm.NextButton.Enabled := False;
    WizardForm.NextButton.Caption := SetupMessage(msgWizardPreparing);
    WizardForm.NextButton.Update;
    Problem := PrepareToInstall(Restart);
    WizardForm.NextButton.Caption := StartButton;
    WizardForm.NextButton.Enabled := True;
    Result := Problem = '';
  until Result or not TryAgain(Problem);
end;

procedure EndCaptureUpdate;
begin
  if not CaptureResumed then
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

function InitializeSetup: Boolean;
begin
  Result := not CheckForMutexes(SetupIsOpen);
  if not Result then
  begin
    SuppressibleMsgBox(CustomMessage('AlreadyOpen'), mbInformation, MB_OK, IDOK);
    Exit;
  end;
  CreateMutex(SetupIsOpen);
  { Silent, AppMutex stops the update by itself. }
  Result := WizardSilent or MyNotesClosed;
end;

procedure DeinitializeSetup;
begin
  if TitleFont then
    RemovePrivateFont(ExpandConstant('{tmp}\EBGaramond-Medium.ttf'), $10, 0);
  EndCaptureUpdate;
end;

{ Where the page of the window begins, to the right of the sidebar that wizard.py draws. }
function PageLeft: Integer;
begin
  Result := WizardForm.ClientWidth * 220 div 596;
end;

function PageWidth: Integer;
begin
  Result := WizardForm.ClientWidth * 348 div 596;
end;

function Below(Control: TControl; Space: Integer): Integer;
begin
  Result := Control.Top + Control.Height + ScaleY(Space);
end;

procedure Put(Text: TNewStaticText; Top: Integer; const Words: String);
begin
  Text.Anchors := [akLeft, akTop];
  Text.AutoSize := False;
  Text.WordWrap := True;
  Text.SetBounds(PageLeft, Top, PageWidth, ScaleY(14));
  Text.Caption := Words;
  Text.AdjustHeight;
end;

procedure PutTitle(Text: TNewStaticText; const Words: String);
begin
  Text.Font.Style := [];
  Text.Font.Size := 18;
  if TitleFont then
  begin
    Text.Font.Name := 'EB Garamond';
    Text.Font.Size := 24;
  end;
  Put(Text, ScaleY(30), Words);
end;

{ The second color of the app, for what explains. Who uses a high contrast keeps the one of Windows. }
procedure Quiet(Control: TControl; Font: TFont);
begin
  if HighContrastActive then
    Exit;
  Control.StyleElements := Control.StyleElements - [seFont];
  if IsDarkInstallMode then
    Font.Color := $9BA7AC
  else
    Font.Color := $5C6467;
end;

function Explain(After: TControl; const Title, Words: String): TControl;
var
  Heading, Text: TNewStaticText;
begin
  Heading := TNewStaticText.Create(WizardForm);
  Heading.Parent := WizardForm.WelcomePage;
  Heading.Font.Style := [fsBold];
  Put(Heading, Below(After, 16), Title);
  Text := TNewStaticText.Create(WizardForm);
  Text.Parent := WizardForm.WelcomePage;
  Quiet(Text, Text.Font);
  Put(Text, Below(Heading, 2), Words);
  Result := Text;
end;

procedure ShowLicenses(Sender: TObject; const Link: String; LinkType: TSysLinkType);
var
  Error: Integer;
begin
  ExtractTemporaryFile('licenses.txt');
  ShellExec('open', ExpandConstant('{tmp}\licenses.txt'), '', '', SW_SHOWNORMAL, ewNoWait, Error);
end;

function DesktopLink: String;
begin
  Result := ExpandConstant('{userdesktop}\MyNotes.lnk');
end;

{ The first installation proposes the icon; an update asks only who does not have it. }
function WantsDesktopIcon: Boolean;
begin
  Result := DesktopIcon.Visible and DesktopIcon.Checked;
end;

procedure InitializeWizard;
var
  Last: TControl;
begin
  AppFolder := WizardDirValue;
  ExtractTemporaryFile('EBGaramond-Medium.ttf');
  TitleFont := AddPrivateFont(ExpandConstant('{tmp}\EBGaramond-Medium.ttf'), $10, 0) > 0;
  if not RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#SetupSetting("AppId")}_is1', 'DisplayVersion', OldVersion) then
    OldVersion := '';

  if OldVersion = '' then
  begin
    PutTitle(WizardForm.WelcomeLabel1, CustomMessage('InstallTitle'));
    Put(WizardForm.WelcomeLabel2, Below(WizardForm.WelcomeLabel1, 6), CustomMessage('InstallIntro'));
    Last := Explain(WizardForm.WelcomeLabel2, CustomMessage('NowTitle'), FmtMessage(CustomMessage('NowText'), ['{#InstalledMB}']));
    Last := Explain(Last, CustomMessage('LaterTitle'), CustomMessage('LaterText'));
  end
  else
  begin
    if OldVersion = '{#MyNotesVersion}' then
    begin
      PutTitle(WizardForm.WelcomeLabel1, CustomMessage('RepairTitle'));
      Put(WizardForm.WelcomeLabel2, Below(WizardForm.WelcomeLabel1, 6), FmtMessage(CustomMessage('RepairIntro'), [OldVersion]));
    end
    else
    begin
      PutTitle(WizardForm.WelcomeLabel1, CustomMessage('UpdateTitle'));
      Put(WizardForm.WelcomeLabel2, Below(WizardForm.WelcomeLabel1, 6), FmtMessage(CustomMessage('UpdateIntro'), [OldVersion, '{#MyNotesVersion}']));
    end;
    Last := Explain(WizardForm.WelcomeLabel2, CustomMessage('KeepTitle'), CustomMessage('KeepText'));
  end;

  DesktopIcon := TNewCheckBox.Create(WizardForm);
  DesktopIcon.Parent := WizardForm.WelcomePage;
  DesktopIcon.SetBounds(PageLeft, Below(Last, 16), PageWidth, ScaleY(20));
  DesktopIcon.Caption := CustomMessage('DesktopIcon');
  DesktopIcon.Checked := OldVersion = '';
  DesktopIcon.Visible := (OldVersion = '') or not FileExists(DesktopLink);

  Licenses := TNewLinkLabel.Create(WizardForm);
  Licenses.Parent := WizardForm.WelcomePage;
  Licenses.SetBounds(PageLeft, 0, PageWidth, ScaleY(14));
  Licenses.Caption := CustomMessage('Licenses');
  Licenses.OnLinkClick := @ShowLicenses;
  Licenses.UseVisualStyle := HighContrastActive;  { Without it the words are black on black. }
  Licenses.AdjustHeight;
  Licenses.Top := WizardForm.WelcomePage.Height - Licenses.Height - ScaleY(8);

  { The other pages have their words in the same place. }
  WizardForm.MainPanel.Height := ScaleY(150);
  WizardForm.InnerNotebook.SetBounds(PageLeft, ScaleY(150), PageWidth, WizardForm.InnerPage.Height - ScaleY(150));
  WizardForm.FilenameLabel.Visible := False;
  WizardForm.ProgressGauge.Top := Below(WizardForm.StatusLabel, 8);
  WizardForm.ProgressGauge.Height := ScaleY(10);
end;

{ The blue of a link is too dark on a dark window: there it takes the color of the words, and stays underlined. }
procedure LightenLink;
var
  Item: TLinkItem;
begin
  Item.Mask := 3;        { LIF_ITEMINDEX and LIF_STATE }
  Item.State := $10;     { LIS_DEFAULTCOLORS }
  Item.StateMask := $10;
  if IsDarkInstallMode then
    SetLinkItem(Licenses.Handle, LM_SETITEM, 0, Item);
end;

procedure PutPage(const Title, Words: String);
begin
  PutTitle(WizardForm.PageNameLabel, Title);
  Put(WizardForm.PageDescriptionLabel, Below(WizardForm.PageNameLabel, 6), Words);
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  case CurPageID of
    wpWelcome:
    begin
      WizardForm.NextButton.Caption := StartButton;
      WizardForm.ActiveControl := WizardForm.NextButton;
      LightenLink;
    end;
    wpPreparing:
      PutPage(SetupMessage(msgWizardPreparing), SetupMessage(msgPreparingDesc));
    wpInstalling:
    begin
      if OldVersion = '' then
        PutPage(CustomMessage('InstallingTitle'), CustomMessage('InstallingText'))
      else
        PutPage(CustomMessage('UpdatingTitle'), CustomMessage('InstallingText'));
      WizardForm.CancelButton.Visible := False;
    end;
    wpFinished:
    begin
      if OldVersion = '' then
      begin
        PutTitle(WizardForm.FinishedHeadingLabel, CustomMessage('InstalledTitle'));
        Put(WizardForm.FinishedLabel, Below(WizardForm.FinishedHeadingLabel, 6), CustomMessage('InstalledText'));
      end
      else
      begin
        PutTitle(WizardForm.FinishedHeadingLabel, CustomMessage('UpdatedTitle'));
        Put(WizardForm.FinishedLabel, Below(WizardForm.FinishedHeadingLabel, 6), FmtMessage(CustomMessage('UpdatedText'), ['{#MyNotesVersion}']));
      end;
      { The list keeps a margin of 4 pixels around its box. }
      WizardForm.RunList.SetBounds(PageLeft - 4, Below(WizardForm.FinishedLabel, 16), PageWidth, ScaleY(30));
      WizardForm.NextButton.Left := WizardForm.CancelButton.Left + WizardForm.CancelButton.Width - WizardForm.NextButton.Width;
    end;
  end;
end;

{ Made for more than one line and a bar: smaller, and with everything in one column. }
procedure InitializeUninstallProgressForm;
var
  Form: TUninstallProgressForm;
  Height: Integer;
begin
  Form := UninstallProgressForm;
  Form.PageDescriptionLabel.Left := Form.PageNameLabel.Left;
  Form.StatusLabel.Left := Form.PageNameLabel.Left - Form.InnerNotebook.Left;
  Form.ProgressBar.SetBounds(Form.StatusLabel.Left, Below(Form.StatusLabel, 6), Form.ClientWidth - 2 * Form.PageNameLabel.Left, ScaleY(10));
  Form.CancelButton.Visible := False;
  Height := Form.InnerNotebook.Top + Below(Form.ProgressBar, 28);
  Form.Top := Form.Top + (Form.ClientHeight - Height) div 2;
  Form.ClientHeight := Height;
  Form.OuterNotebook.Height := Height;
  Form.InnerNotebook.Height := Height - Form.InnerNotebook.Top;
end;

function InitializeUninstall: Boolean;
var
  Problem: String;
begin
  Result := UninstallSilent or MyNotesClosed;
  while Result do
  begin
    Problem := '';
    if EngineIsRunning then
      Problem := CustomMessage('EngineBusy')
    else if not UninstallSilent and not AcquireCaptureLease then
      Problem := CustomMessage('CaptureBusy');
    if Problem = '' then
      Exit;
    if UninstallSilent then
    begin
      SuppressibleMsgBox(Problem, mbError, MB_OK, IDOK);
      Result := False;
    end
    else
      Result := TryAgain(Problem);
  end;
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
