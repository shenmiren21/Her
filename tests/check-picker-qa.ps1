param(
    [Parameter(Mandatory=$true)][string]$Exe,
    [Parameter(Mandatory=$true)][string]$RunDir,
    [ValidateRange(1,1000)][int]$Rounds = 100,
    [ValidateRange(5,120)][int]$WaitSeconds = 20
)
$ErrorActionPreference = 'Stop'
$stage = 'setup'
$app = $null
$round = 0
$result = 'BLOCKED'
$reason = 'worker did not complete'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$events = Join-Path $RunDir 'events.jsonl'
if (Test-Path -LiteralPath $events) { throw 'Run directory must be new.' }
function Write-Event([string]$kind, [hashtable]$fields) {
    $record = @{kind=$kind; stage=$stage; utc=[DateTime]::UtcNow.ToString('o'); round=$round}
    foreach ($key in $fields.Keys) { $record[$key] = $fields[$key] }
    if ($null -ne $app) { $record.pid = $app.Id }
    [IO.File]::AppendAllText($events, (($record | ConvertTo-Json -Compress -Depth 5) + [Environment]::NewLine), $utf8)
}
function Assert-Alive {
    $app.Refresh()
    if ($app.HasExited) {
        $script:result = 'FAIL'
        throw "HER exited unexpectedly at $stage, exit code $($app.ExitCode)"
    }
}
function Wait-Condition([scriptblock]$probe) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        Assert-Alive
        $v = & $probe
        if ($v) { return $v }
        Start-Sleep -Milliseconds 150
    } while ($timer.Elapsed.TotalSeconds -lt $WaitSeconds)
    throw "Timed out at $stage"
}
try {
    if ($env:OS -ne 'Windows_NT' -or -not [Environment]::UserInteractive) {
        throw 'A dedicated interactive Windows session is required.'
    }
    $Exe = (Resolve-Path -LiteralPath $Exe).Path
    if (Get-Process -Name @('HER', [IO.Path]::GetFileNameWithoutExtension($Exe)) -ErrorAction SilentlyContinue) {
        throw 'Close existing HER instances manually; this test will not stop them.'
    }
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class HerQaNative {
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h,int id);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint msg,IntPtr wp,IntPtr lp);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls,string title);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
}
"@
    $profile = Join-Path $RunDir 'profile'
    [void][IO.Directory]::CreateDirectory($profile)
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $Exe
    $start.WorkingDirectory = [IO.Path]::GetDirectoryName($Exe)
    $start.UseShellExecute = $false
    $start.EnvironmentVariables['LOCALAPPDATA'] = $profile
    $start.EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER'] = (Join-Path $profile 'webview')
    $start.EnvironmentVariables.Remove('MAGPIE_API_KEY')
    $stage = 'launch'
    $app = [Diagnostics.Process]::Start($start)
    Write-Event 'started' @{process_start_utc=$app.StartTime.ToUniversalTime().ToString('o'); profile=$profile}
    $stage = 'startup'
    [void](Wait-Condition { if ($app.MainWindowHandle -ne [IntPtr]::Zero -and [HerQaNative]::IsWindowVisible($app.MainWindowHandle)) { $true } })
    $cond = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,'添加截图')
    for ($round=1; $round -le $Rounds; $round++) {
        $stage = 'locate-upload'
        $plus = Wait-Condition {
            $root = [Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
            $root.FindFirst([Windows.Automation.TreeScope]::Descendants,$cond)
        }
        $stage = 'open-picker'
        $plus.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        $stage = 'locate-native-dialog'
        $dialog = Wait-Condition {
            $d = [HerQaNative]::FindWindow('#32770','选择聊天截图')
            if ($d -eq [IntPtr]::Zero) { return }
            [uint32]$owner = 0
            [void][HerQaNative]::GetWindowThreadProcessId($d,[ref]$owner)
            if ($owner -eq $app.Id -and [HerQaNative]::IsWindowVisible($d)) { $d }
        }
        $cancel = [HerQaNative]::GetDlgItem($dialog,2)
        if ($cancel -eq [IntPtr]::Zero -or -not [HerQaNative]::IsWindowEnabled($cancel)) { throw 'Native Cancel control unavailable.' }
        $stage = 'post-cancel'
        if (-not [HerQaNative]::PostMessage($cancel,0xF5,[IntPtr]::Zero,[IntPtr]::Zero)) { throw 'Cancel click was not accepted by the OS.' }
        Write-Event 'action' @{action='native_cancel_bm_click'; dialog=$dialog.ToInt64()}
        $stage = 'after-cancel'
        try {
            [void](Wait-Condition {
                (-not [HerQaNative]::IsWindowVisible($dialog)) -and
                ($app.MainWindowHandle -ne [IntPtr]::Zero) -and
                [HerQaNative]::IsWindowVisible($app.MainWindowHandle) -and
                [HerQaNative]::IsWindowEnabled($app.MainWindowHandle) -and $app.Responding
            })
        } catch {
            if ($result -ne 'FAIL' -and -not [HerQaNative]::IsWindowVisible($dialog)) {
                $script:result = 'FAIL'
            }
            throw
        }
        Start-Sleep -Milliseconds 900
        Assert-Alive
        if ($app.MainWindowHandle -eq [IntPtr]::Zero -or -not [HerQaNative]::IsWindowVisible($app.MainWindowHandle) -or -not [HerQaNative]::IsWindowEnabled($app.MainWindowHandle) -or -not $app.Responding) {
            $script:result = 'FAIL'
            throw 'Main window unavailable after Cancel.'
        }
        Write-Event 'round_pass' @{window=$app.MainWindowHandle.ToInt64(); responding=$app.Responding; private_bytes=$app.PrivateMemorySize64; handles=$app.HandleCount}
    }
    $round=$Rounds
    $stage='complete'
    $result='PASS'
    $reason='All requested native Cancel cycles completed; process and main window checks only.'
} catch {
    $reason=$_.Exception.Message
    if ($null -ne $app) {
        $app.Refresh()
        if ($app.HasExited) {
            $result='FAIL'
            $reason="$reason (exit code $($app.ExitCode))"
        }
    }
} finally {
    if ($null -ne $app) {
        $app.Refresh()
        if ($app.HasExited -and $result -ne 'FAIL') {
            $result='FAIL'
            $reason="Unexpected exit before test shutdown: $($app.ExitCode)"
        }
    }
    $data=@{result=$result; reason=$reason; planned=$Rounds}
    if ($null -ne $app) {
        $data.exited=$app.HasExited
        if ($app.HasExited) { $data.exit_code=$app.ExitCode }
    }
    Write-Event 'terminal' $data
    # Only request normal closure on the exact child Process object. No name-wide kill.
    if ($null -ne $app -and -not $app.HasExited) { [void]$app.CloseMainWindow() }
}
switch ($result) { 'PASS' { exit 0 } 'FAIL' { exit 1 } default { exit 2 } }
