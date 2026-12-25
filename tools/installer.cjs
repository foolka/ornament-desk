const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { verifyPackage } = require("./build.cjs");
const { version } = require("../package.json");

const release = path.resolve(__dirname, "../release");
const source = path.join(release, "OrnamentDesk-win32-x64");
const base = "ornament-desk-" + version + "-windows-x64-setup";

// Per-user setup. Never launch the dashboard, close other processes or edit user data.
const script = String.raw`[Setup]
AppId=com.fermionaplay.ornamentdesk
AppName=Ornament Desk
AppVersion={#AppVersion}
AppPublisher=FermionaPlay
DefaultDirName={localappdata}\Programs\Ornament Desk
UsePreviousAppDir=no
DisableDirPage=yes
DefaultGroupName=Ornament Desk
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern
SetupIconFile={#PackageDir}\resources\app.ico
UninstallDisplayIcon={app}\OrnamentDesk.exe
OutputDir={#OutputDir}
OutputBaseFilename={#OutputName}
Compression=lzma2
SolidCompression=yes
CloseApplications=no
RestartApplications=no

[Languages]
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "uk"; MessagesFile: "compiler:Languages\Ukrainian.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
ru.CloseApp=Закройте Ornament Desk через меню в трее. Данные сохранятся.
uk.CloseApp=Закрийте Ornament Desk через меню в треї. Дані збережуться.
en.CloseApp=Exit Ornament Desk from the system tray. Your data will be kept.
ru.CheckError=Не удалось проверить, закрыт ли Ornament Desk. Операция отменена.
uk.CheckError=Не вдалося перевірити, чи закрито Ornament Desk. Операцію скасовано.
en.CheckError=Cannot check if Ornament Desk is closed. Operation canceled.

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

[Files]
Source: "{#PackageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\Ornament Desk\Ornament Desk"; Filename: "{app}\OrnamentDesk.exe"; WorkingDir: "{app}"; AppUserModelID: "com.fermionaplay.ornamentdesk"
Name: "{userdesktop}\Ornament Desk"; Filename: "{app}\OrnamentDesk.exe"; WorkingDir: "{app}"; AppUserModelID: "com.fermionaplay.ornamentdesk"; Tasks: desktopicon

[Code]
function ProcessGuard(): String;
var Locator, Services, Items: Variant;
begin
  Result := '';
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Services := Locator.ConnectServer('.', 'root\CIMV2');
    Items := Services.ExecQuery('SELECT ProcessId FROM Win32_Process WHERE Name = ''OrnamentDesk.exe''');
    if Items.Count > 0 then
      Result := CustomMessage('CloseApp');
  except
    Result := CustomMessage('CheckError');
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := ProcessGuard();
end;

function InitializeUninstall(): Boolean;
var Reason: String;
begin
  Reason := ProcessGuard();
  Result := Reason = '';
  if not Result then MsgBox(Reason, mbInformation, MB_OK);
end;
`;

// Use an existing compiler only. ISCC_EXE also accepts a local portable toolchain.
function installer() {
	const compiler = process.env.ISCC_EXE || [
		process.env["ProgramFiles(x86)"], process.env.ProgramFiles,
		path.join(process.env.LOCALAPPDATA, "Programs"),
	].filter(Boolean).map(dir => path.join(dir, "Inno Setup 6/ISCC.exe")).find(file => fs.existsSync(file));
	if (!compiler || !fs.existsSync(compiler))
		throw Error("Укажите ISCC_EXE: путь к ISCC.exe из Inno Setup 6.");
	verifyPackage(source);
	const definition = path.join(release, "ornament-desk.iss");
	fs.writeFileSync(definition, "\uFEFF" + script.replaceAll("\n", "\r\n"));
	execFileSync(compiler, [
		"/Qp", "/DAppVersion=" + version, "/DPackageDir=" + source,
		"/DOutputDir=" + release, "/DOutputName=" + base, definition,
	], { stdio: "inherit", windowsHide: true });
	const file = path.join(release, base + ".exe");
	const digest = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
	fs.writeFileSync(file + ".sha256", digest + "  " + path.basename(file) + "\n");
	console.log(file);
}

if (require.main === module) installer();
