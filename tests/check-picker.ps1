$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class HerPickerCheck {
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr hwnd,int id);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd,uint msg,IntPtr wp,IntPtr lp);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls,string name);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
}
"@
if(Get-Process -Name HER -ErrorAction SilentlyContinue){throw 'Close HER before this test.'}
$dir=Join-Path ([IO.Path]::GetTempPath()) ('her-test-'+[guid]::NewGuid())
[void][IO.Directory]::CreateDirectory($dir)
$start=New-Object System.Diagnostics.ProcessStartInfo
$start.FileName=Join-Path $PSScriptRoot 'HER.exe'
$start.UseShellExecute=$false
$start.EnvironmentVariables['LOCALAPPDATA']=$dir
$start.EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER']=(Join-Path $dir 'webview')
$app=[Diagnostics.Process]::Start($start)
function Wait-HerCondition([scriptblock]$probe,[string]$label){
 $until=(Get-Date).AddSeconds(20)
 do{
  Start-Sleep -Milliseconds 250
  $app.Refresh()
  if($app.HasExited){throw "HER exited at $label, code $($app.ExitCode)"}
  $v=& $probe
  if($v){return $v}
 }while((Get-Date) -lt $until)
 throw "Timeout at $label. Check window and accessibility support."
}
try {
 $hwnd=Wait-HerCondition {if($app.MainWindowHandle -ne [IntPtr]::Zero){$app.MainWindowHandle}} 'startup'
 $root=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
 $cond=New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty,'添加截图')
 foreach($round in 1..3){
  $plus=Wait-HerCondition {$root.FindFirst([Windows.Automation.TreeScope]::Descendants,$cond)} 'find upload button'
  $plus.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  $dialog=Wait-HerCondition {
    $d=[HerPickerCheck]::FindWindow('#32770','选择聊天截图')
    [uint32]$owner=0
    [void][HerPickerCheck]::GetWindowThreadProcessId($d,[ref]$owner)
    if($owner -eq $app.Id){$d}
  } 'native picker'
  $cancel=[HerPickerCheck]::GetDlgItem($dialog,2)
  if($cancel -eq [IntPtr]::Zero){throw 'Cancel button not found'}
  if(![HerPickerCheck]::PostMessage($cancel,0xF5,[IntPtr]::Zero,[IntPtr]::Zero)){throw 'Cancel click failed'}
  [void](Wait-HerCondition {(![HerPickerCheck]::IsWindowVisible($dialog)) -and [HerPickerCheck]::IsWindowVisible($hwnd) -and [HerPickerCheck]::IsWindowEnabled($hwnd)} 'after cancellation')
  Start-Sleep -Milliseconds 900
  if($app.HasExited -or ![HerPickerCheck]::IsWindowVisible($hwnd) -or !$app.Responding){throw "HER unavailable after cancellation $round"}
  Write-Host "PASS $round - HER still visible and responding"
 }
}finally{
 if(!$app.HasExited){[void]$app.CloseMainWindow()}
 Write-Host "Isolated test profile: $dir"
}
