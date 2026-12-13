# AuraFolio 真输入验收工具
#
# 目的：把"点一下、按一下"变成可复跑的一行命令。早先只能用页面内合成事件，
# 页面收到 isTrusted=false，指针捕获/拖拽/键盘布局都不可靠；这个脚本走 Windows
# user32，注入的是真实输入，页面看到 isTrusted=true，且不重启应用、不中断会话。
#
# 用法：
#   .\aura-input.ps1 -Click 404,26                 # 页面坐标（CSS px），窗口会被置前
#   .\aura-input.ps1 -Key Escape                   # 支持的键：Escape / Enter / Tab
#   .\aura-input.ps1 -Click 404,26 -ThenKey Escape # 先点后按
#   .\aura-input.ps1 -Click 404,26 -DryRun         # 只打印换算后的屏幕坐标
#
# 坐标换算：ClientToScreen(0,0) + 页面坐标。本机实测这两个单位同一把尺子：
# 页面 innerWidth=1294（CSS px）与 GetClientRect 的 1293 相等，GetWindowRect 的
# (978,522) 与 window.screenX/screenY 也相等——pwsh 的 user32 坐标已被系统按 CSS
# 像素虚拟化，所以**不要**再乘 DPR（150% 缩放下乘上去会偏移 240px）。
# 判定方法：若 GetClientRect 宽度 ≈ innerWidth，就原样相加；若相差一个缩放倍数，
# 再补乘 GetDpiForWindow/96。页面坐标可用 eval.request 读 getBoundingClientRect 得到，例如：
#   (function(){var r=document.querySelector('.auraf-mini').getBoundingClientRect();
#    return JSON.stringify({x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)})})()
param(
  [string]$ClickAt = '',
  [string]$Key = '',
  [switch]$Ctrl,
  [switch]$DryRun
)

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class AuraInput {
  [StructLayout(LayoutKind.Sequential)] public struct P { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref P p);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out P p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, IntPtr e);
}
"@

$vk = @{ Escape = 0x1B; Enter = 0x0D; Tab = 0x09; '/' = 0xBF; k = 0x4B }
$VK_CONTROL = 0x11
# 命令行里 `-Click 404,26` 经 -File 传递时是一个字符串，不是数组；这里解析成两个整数。
$Click = @()
if ($ClickAt -ne '') {
  # 同时接受 "480,87" 和 "480 87"：-File 传参时逗号可能已被 PowerShell 吃掉。
  $Click = @($ClickAt -split '\s*[, ]\s*' | ForEach-Object { [int]$_ })
}
$proc = Get-Process -Name electron -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowHandle -ne 0 } |
  Select-Object -First 1
if (-not $proc) { throw 'no AuraFolio window found (is the app running?)' }
$hwnd = $proc.MainWindowHandle
[void][AuraInput]::SetForegroundWindow($hwnd)

$saved = New-Object AuraInput+P
[void][AuraInput]::GetCursorPos([ref]$saved)

try {
  if ($Click.Count -eq 2) {
    $origin = New-Object AuraInput+P
    [void][AuraInput]::ClientToScreen($hwnd, [ref]$origin)
    $sx = $origin.X + $Click[0]
    $sy = $origin.Y + $Click[1]
    Write-Host ("click page=({0},{1}) -> screen=({2},{3})" -f $Click[0], $Click[1], $sx, $sy)
    if (-not $DryRun) {
      [void][AuraInput]::SetCursorPos($sx, $sy)
      Start-Sleep -Milliseconds 150
      [AuraInput]::mouse_event(0x0002, 0, 0, 0, [IntPtr]::Zero)
      Start-Sleep -Milliseconds 60
      [AuraInput]::mouse_event(0x0004, 0, 0, 0, [IntPtr]::Zero)
      Write-Host 'click sent'
    }
  } elseif ($Click.Count -ne 0) {
    throw 'Click takes exactly two values: -Click <x>,<y>'
  }

  if ($Key -ne '') {
    $code = $vk[$Key]
    if ($null -eq $code) { throw "unsupported key: $Key (supported: $($vk.Keys -join ', '))" }
    Write-Host "key $Key (vk=$('0x{0:X}' -f $code))"
    if (-not $DryRun) {
      if ($Ctrl) { [AuraInput]::keybd_event([byte]$VK_CONTROL, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 30 }
      [AuraInput]::keybd_event([byte]$code, 0, 0, [IntPtr]::Zero)
      Start-Sleep -Milliseconds 40
      [AuraInput]::keybd_event([byte]$code, 0, 2, [IntPtr]::Zero)
      if ($Ctrl) { Start-Sleep -Milliseconds 30; [AuraInput]::keybd_event([byte]$VK_CONTROL, 0, 2, [IntPtr]::Zero) }
      Write-Host ('key sent' + $(if ($Ctrl) { ' (with Ctrl)' } else { '' }))
    }
  }
} finally {
  if (-not $DryRun) { [void][AuraInput]::SetCursorPos($saved.X, $saved.Y) }
}
