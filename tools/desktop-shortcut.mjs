import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';

// Keep paths out of PowerShell source and let Windows resolve redirected desktops.
const createLink=String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$desktop=$env:TRIO_LINK_DESKTOP
if (!$desktop) { $desktop=[Environment]::GetFolderPath('DesktopDirectory') }
$root=$env:TRIO_LINK_ROOT
$target=Join-Path $root 'Open-Dashboard.cmd'
$icon=Join-Path $root 'native\agent-trio.ico'
if (![IO.Directory]::Exists($desktop) -or ![IO.File]::Exists($target)) {
    throw 'Desktop or Dashboard launcher unavailable'
}
$shell=New-Object -ComObject WScript.Shell
$name='Agent Trio Dashboard'
# Reuse a numbered link even if the original name has since become free.
foreach ($file in [IO.Directory]::EnumerateFiles($desktop, $name+'*.lnk')) {
    if ([IO.Path]::GetFileName($file) -notmatch '^Agent Trio Dashboard( \(\d+\))?\.lnk$') { continue }
    if ([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) { continue }
    try {
        $link=$shell.CreateShortcut($file)
        if ($link.TargetPath -eq $target -and !$link.Arguments -and $link.WorkingDirectory -eq $root) {
            return $file
        }
    } catch { continue }
}

# Save privately first. File.Move refuses to overwrite even in a race.
$temp=Join-Path $desktop ([Guid]::NewGuid().ToString()+'.lnk')
try {
    $link=$shell.CreateShortcut($temp)
    $link.TargetPath=$target
    $link.WorkingDirectory=$root
    $link.Description=$name
    $link.IconLocation=$icon+',0'
    $link.Save()
    $public=[Environment]::GetFolderPath('CommonDesktopDirectory')
    for ($i=1; ; $i++) {
        $leaf=if ($i -eq 1) { $name+'.lnk' } else { $name+' ('+$i+').lnk' }
        $path=Join-Path $desktop $leaf
        if ((Test-Path -LiteralPath $path) -or ($public -and (Test-Path -LiteralPath (Join-Path $public $leaf)))) { continue }
        [IO.File]::Move($temp,$path)
        return $path
    }
} finally {
    if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
}
`;

export function ensureShortcut({root=resolve(import.meta.dirname,'..'),desktop=''}={}) {
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  return execFileSync(shell,['-NoProfile','-NonInteractive','-Command',createLink],{
    env:{...process.env,TRIO_LINK_ROOT:root,TRIO_LINK_DESKTOP:desktop},
    windowsHide:true,encoding:'utf8',timeout:15000,stdio:['ignore','pipe','pipe']
  }).trim();
}

export function reportShortcut(print,create=ensureShortcut) {
  try {
    print('桌面快捷方式  '+create());
  } catch {
    print('未能创建桌面快捷方式。请双击 Open-Dashboard.cmd 打开看板。');
  }
}
