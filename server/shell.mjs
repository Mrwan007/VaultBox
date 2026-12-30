// Native Windows helpers for the local Node backend: folder / file / save
// dialogs and clipboard access, implemented with built-in Windows PowerShell +
// WinForms so no extra native modules are required. Everything runs locally.

import { spawn } from "node:child_process";

const IS_WIN = process.platform === "win32";

function runPowerShell(script, { env = {}, stdin = null, timeoutMs = 10 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!IS_WIN) {
      reject(new Error("仅支持 Windows"));
      return;
    }
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-WindowStyle", "Hidden", "-Command", script],
      {
        env: { ...process.env, ...env },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    const out = [];
    const err = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      reject(new Error("系统对话框响应超时"));
    }, timeoutMs);
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
    if (stdin !== null) child.stdin.end(stdin, "utf8");
    else child.stdin.end();
  });
}

const DIALOG_PRELUDE = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.WindowState = 'Minimized'
$owner.StartPosition = 'Manual'
$owner.Location = New-Object System.Drawing.Point(-2000, -2000)
$owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.Show() | Out-Null
`;

const DIALOG_EPILOGUE = `
$owner.Close()
$owner.Dispose()
`;

/** Show the native folder picker. Resolves to the chosen path or null. */
export async function pickFolder(title, startDir) {
  const script = `${DIALOG_PRELUDE}
try {
  $d = New-Object System.Windows.Forms.FolderBrowserDialog
  $d.Description = $env:VBX_TITLE
  $d.ShowNewFolderButton = $true
  if ($env:VBX_START -and (Test-Path -LiteralPath $env:VBX_START)) { $d.SelectedPath = $env:VBX_START }
  if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }
} finally {
  ${DIALOG_EPILOGUE}
}`;
  const res = await runPowerShell(script, {
    env: { VBX_TITLE: title || "选择文件夹", VBX_START: startDir || "" },
  });
  const p = res.stdout.trim();
  return p ? p : null;
}

/** Show the native open-file picker. `filter` is a WinForms filter string. */
export async function pickFile(title, filter, startDir) {
  const script = `${DIALOG_PRELUDE}
try {
  $d = New-Object System.Windows.Forms.OpenFileDialog
  $d.Title = $env:VBX_TITLE
  $d.Filter = $env:VBX_FILTER
  $d.CheckFileExists = $true
  $d.Multiselect = $false
  if ($env:VBX_START -and (Test-Path -LiteralPath $env:VBX_START)) { $d.InitialDirectory = $env:VBX_START }
  if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }
} finally {
  ${DIALOG_EPILOGUE}
}`;
  const res = await runPowerShell(script, {
    env: {
      VBX_TITLE: title || "选择文件",
      VBX_FILTER: filter || "所有文件 (*.*)|*.*",
      VBX_START: startDir || "",
    },
  });
  const p = res.stdout.trim();
  return p ? p : null;
}

/** Show the native save-file dialog. Resolves to the chosen path or null. */
export async function pickSave(title, defaultName, filter, startDir) {
  const script = `${DIALOG_PRELUDE}
try {
  $d = New-Object System.Windows.Forms.SaveFileDialog
  $d.Title = $env:VBX_TITLE
  $d.Filter = $env:VBX_FILTER
  $d.FileName = $env:VBX_NAME
  $d.OverwritePrompt = $true
  $d.AddExtension = $true
  if ($env:VBX_START -and (Test-Path -LiteralPath $env:VBX_START)) { $d.InitialDirectory = $env:VBX_START }
  if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }
} finally {
  ${DIALOG_EPILOGUE}
}`;
  const res = await runPowerShell(script, {
    env: {
      VBX_TITLE: title || "保存文件",
      VBX_NAME: defaultName || "file",
      VBX_FILTER: filter || "所有文件 (*.*)|*.*",
      VBX_START: startDir || "",
    },
  });
  const p = res.stdout.trim();
  return p ? p : null;
}

/** Put text on the Windows clipboard (UTF-8 safe: passed as base64 in env). */
export async function clipboardWrite(text) {
  const b64 = Buffer.from(text, "utf8").toString("base64");
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$t = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:VBX_B64))
Set-Clipboard -Value $t
`;
  const res = await runPowerShell(script, { env: { VBX_B64: b64 }, timeoutMs: 30_000 });
  if (res.code !== 0) throw new Error((res.stderr || "Set-Clipboard failed").trim());
}

/** Read text from the Windows clipboard (returns "" when empty). */
export async function clipboardRead() {
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$t = Get-Clipboard -Raw -ErrorAction SilentlyContinue
if ($null -eq $t) { $t = '' }
[Console]::Out.Write([Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]$t)))
`;
  const res = await runPowerShell(script, { timeoutMs: 30_000 });
  if (res.code !== 0) throw new Error((res.stderr || "Get-Clipboard failed").trim());
  const b64 = res.stdout.trim();
  if (!b64) return "";
  return Buffer.from(b64, "base64").toString("utf8");
}

export async function clipboardClear() {
  const script = `Set-Clipboard -Value ''`;
  await runPowerShell(script, { timeoutMs: 30_000 });
}

export function shellAvailable() {
  return IS_WIN;
}
