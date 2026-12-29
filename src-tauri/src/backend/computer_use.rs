//! 自有电脑操控实现：Windows 下通过系统 Win32/WinForms（PowerShell 承载）完成窗口枚举、截屏与键鼠输入。
//! 替代原版 CUA 原生驱动，所有动作按固定白名单执行，不拼接用户脚本。

use serde_json::{Value, json};
use tauri::Manager as _;

use super::error::{BackendError, BackendResult, CommandResult, IntoCommandResult as _};

const MAX_TYPE_CHARS: usize = 20_000;

/// PowerShell 固定脚本（按 action 分支执行），UTF-16LE 编码后经 -EncodedCommand 传入。
const CUA_SCRIPT: &str = r##"$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
if (-not ('ICCuaNative' -as [type])) {
Add-Type @"
using System;
using System.Runtime.InteropServices;
public struct ICCuaRect { public int Left; public int Top; public int Right; public int Bottom; }
public static class ICCuaNative {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out ICCuaRect lpRect);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public static void Wheel(int delta) { mouse_event(0x0800, 0, 0, unchecked((uint)delta), UIntPtr.Zero); }
  public static void Key(byte vk, bool down) { keybd_event(vk, 0, down ? 0u : 2u, UIntPtr.Zero); }
  [StructLayout(LayoutKind.Sequential)] private struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] private struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] private struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
  [StructLayout(LayoutKind.Explicit)] private struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
  [StructLayout(LayoutKind.Sequential)] private struct INPUT { public uint type; public INPUTUNION u; }
  [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  private static void SendUnicode(char ch, bool keyUp) {
    INPUT[] inputs = new INPUT[1];
    inputs[0].type = 1;
    inputs[0].u.ki.wVk = 0;
    inputs[0].u.ki.wScan = (ushort)ch;
    inputs[0].u.ki.dwFlags = 0x0004u | (keyUp ? 0x0002u : 0u);
    inputs[0].u.ki.time = 0;
    inputs[0].u.ki.dwExtraInfo = IntPtr.Zero;
    SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
  }
  public static void TypeUnicode(string text) {
    for (int i = 0; i < text.Length; i++) {
      char ch = text[i];
      if (char.IsHighSurrogate(ch) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1])) {
        SendUnicode(ch, true);
        SendUnicode(text[i + 1], true);
        SendUnicode(text[i + 1], false);
        SendUnicode(ch, false);
        i++;
      } else {
        SendUnicode(ch, true);
        SendUnicode(ch, false);
      }
      if ((i & 63) == 63) System.Threading.Thread.Sleep(8);
    }
  }
}
"@
}
[void][ICCuaNative]::SetProcessDPIAware()
$inputData = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())) | ConvertFrom-Json
$action = [string]$inputData.action
$result = @{ ok = $true }
$keyMap = @{
  'CTRL' = 0x11; 'CONTROL' = 0x11; 'ALT' = 0x12; 'SHIFT' = 0x10; 'WIN' = 0x5B
  'ENTER' = 0x0D; 'RETURN' = 0x0D; 'TAB' = 0x09; 'ESC' = 0x1B; 'ESCAPE' = 0x1B
  'SPACE' = 0x20; 'BACKSPACE' = 0x08; 'DELETE' = 0x2E; 'DEL' = 0x2E; 'INSERT' = 0x2D
  'UP' = 0x26; 'DOWN' = 0x28; 'LEFT' = 0x25; 'RIGHT' = 0x27; 'HOME' = 0x24; 'END' = 0x23
  'PGUP' = 0x21; 'PAGEUP' = 0x21; 'PGDN' = 0x22; 'PAGEDOWN' = 0x22
  'F1' = 0x70; 'F2' = 0x71; 'F3' = 0x72; 'F4' = 0x73; 'F5' = 0x74; 'F6' = 0x75
  'F7' = 0x76; 'F8' = 0x77; 'F9' = 0x78; 'F10' = 0x79; 'F11' = 0x7A; 'F12' = 0x7B
  'PLUS' = 0xBB; 'MINUS' = 0xBD; 'COMMA' = 0xBC; 'PERIOD' = 0xBE; 'SLASH' = 0xBF
  'SEMICOLON' = 0xBA; 'APOSTROPHE' = 0xDE; 'LBRACKET' = 0xDB; 'RBRACKET' = 0xDD
  'BACKSLASH' = 0xDC; 'GRAVE' = 0xC0; 'EQUALS' = 0xBB; 'PRINTSCREEN' = 0x2C; 'PAUSE' = 0x13
}
function Send-KeyCombo([string]$combo) {
  $tokens = $combo.ToUpperInvariant().Split('+')
  $mods = New-Object System.Collections.Generic.List[int]
  $keyVk = $null
  foreach ($rawToken in $tokens) {
    $token = $rawToken.Trim()
    if ($token -eq '') { continue }
    if ($token -eq 'CTRL' -or $token -eq 'CONTROL') { $mods.Add(0x11) }
    elseif ($token -eq 'ALT') { $mods.Add(0x12) }
    elseif ($token -eq 'SHIFT') { $mods.Add(0x10) }
    elseif ($token -eq 'WIN') { $mods.Add(0x5B) }
    elseif ($keyMap.ContainsKey($token)) { $keyVk = [int]$keyMap[$token] }
    elseif ($token.Length -eq 1 -and ([int][char]$token -ge 48 -and [int][char]$token -le 90)) { $keyVk = [int][char]$token }
    else { throw ('不支持的按键：' + $token) }
  }
  if ($null -eq $keyVk) { throw '缺少主键' }
  foreach ($modifier in $mods) { [ICCuaNative]::Key([byte]$modifier, $true); Start-Sleep -Milliseconds 15 }
  [ICCuaNative]::Key([byte]$keyVk, $true)
  Start-Sleep -Milliseconds 25
  [ICCuaNative]::Key([byte]$keyVk, $false)
  for ($i = $mods.Count - 1; $i -ge 0; $i--) { [ICCuaNative]::Key([byte]$mods[$i], $false) }
}
function Select-UiaTarget {
  $root = $null
  if ($null -ne $inputData.id) {
    try { $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][int64]$inputData.id) } catch {}
  }
  if ($null -eq $root) {
    try { $root = [System.Windows.Automation.AutomationElement]::FocusedElement } catch {}
  }
  if ($null -eq $root) { $root = [System.Windows.Automation.AutomationElement]::RootElement }
  $name = [string]$inputData.name
  $autoId = [string]$inputData.automationId
  $controlType = [string]$inputData.controlType
  $className = [string]$inputData.className
  if (-not $name -and -not $autoId -and -not $controlType -and -not $className) {
    throw '需要至少一个元素选择条件（name/automationId/controlType/className）'
  }
  $index = 0
  if ($null -ne $inputData.index) { $index = [Math]::Max(0, [Math]::Min(500, [int]$inputData.index)) }
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  $count = [Math]::Min($all.Count, 1500)
  $found = $null
  $seen = 0
  for ($i = 0; $i -lt $count; $i++) {
    $el = $all.Item($i)
    try {
      $cur = $el.Current
      if ($name -and [string]$cur.Name -ne $name) { continue }
      if ($autoId -and [string]$cur.AutomationId -ne $autoId) { continue }
      if ($className -and [string]$cur.ClassName -ne $className) { continue }
      if ($controlType) {
        $ct = [string]$cur.ControlType.ProgrammaticName
        if ($ct.StartsWith('ControlType.')) { $ct = $ct.Substring(12) }
        if ($ct -ne $controlType) { continue }
      }
      if ($seen -eq $index) { $found = $el; break }
      $seen++
    } catch {}
  }
  if ($null -eq $found) { throw '未找到匹配的 UIA 元素' }
  return $found
}
function Get-UiaMatched($target) {
  $rect = $target.Current.BoundingRectangle
  $ct = [string]$target.Current.ControlType.ProgrammaticName
  if ($ct.StartsWith('ControlType.')) { $ct = $ct.Substring(12) }
  $mx = 0; $my = 0; $mw = 0; $mh = 0
  if (-not [double]::IsNaN($rect.X)) { $mx = [int]$rect.X }
  if (-not [double]::IsNaN($rect.Y)) { $my = [int]$rect.Y }
  if (-not [double]::IsNaN($rect.Width)) { $mw = [int]$rect.Width }
  if (-not [double]::IsNaN($rect.Height)) { $mh = [int]$rect.Height }
  return [pscustomobject]@{
    name = [string]$target.Current.Name
    automationId = [string]$target.Current.AutomationId
    controlType = $ct
    className = [string]$target.Current.ClassName
    x = $mx
    y = $my
    width = $mw
    height = $mh
  }
}
try {
  switch ($action) {
    'windows' {
      $fg = [ICCuaNative]::GetForegroundWindow()
      $list = @()
      foreach ($p in Get-Process) {
        $handle = $p.MainWindowHandle
        if ($handle -ne $null -and [int64]$handle -ne 0 -and -not [string]::IsNullOrWhiteSpace($p.MainWindowTitle)) {
          $rect = [ICCuaRect]::new()
          if ([ICCuaNative]::GetWindowRect($handle, [ref]$rect)) {
            $w = $rect.Right - $rect.Left
            $h = $rect.Bottom - $rect.Top
            if ($w -gt 0 -and $h -gt 0) {
              $list += [pscustomobject]@{
                id = [int64]$handle
                title = [string]$p.MainWindowTitle
                process = [string]$p.ProcessName
                pid = [int]$p.Id
                x = $rect.Left
                y = $rect.Top
                width = $w
                height = $h
                foreground = ([int64]$handle -eq [int64]$fg)
              }
            }
          }
        }
      }
      $result.windows = @($list | Sort-Object @{ Expression = { if ($_.foreground) { 0 } else { 1 } } } | Select-Object -First 30)
    }
    'screenshot' {
      $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $bitmap = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
      $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
      try { $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size) } finally { $graphics.Dispose() }
      $target = [string]$inputData.path
      $bitmap.Save($target, [System.Drawing.Imaging.ImageFormat]::Png)
      $bitmap.Dispose()
      $result.path = $target
      $result.width = [int]$bounds.Width
      $result.height = [int]$bounds.Height
    }
    'click' {
      $x = [int]$inputData.x
      $y = [int]$inputData.y
      [void][ICCuaNative]::SetCursorPos($x, $y)
      Start-Sleep -Milliseconds 40
      $button = [string]$inputData.button
      $count = 1
      if ($null -ne $inputData.count) { $count = [Math]::Max(1, [Math]::Min(3, [int]$inputData.count)) }
      $down = 0x0002
      $up = 0x0004
      if ($button -eq 'right') { $down = 0x0008; $up = 0x0010 }
      elseif ($button -eq 'middle') { $down = 0x0020; $up = 0x0040 }
      for ($i = 0; $i -lt $count; $i++) {
        [ICCuaNative]::mouse_event([uint32]$down, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 30
        [ICCuaNative]::mouse_event([uint32]$up, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 70
      }
    }
    'move' {
      [void][ICCuaNative]::SetCursorPos([int]$inputData.x, [int]$inputData.y)
    }
    'drag' {
      $fromX = [int]$inputData.fromX
      $fromY = [int]$inputData.fromY
      $toX = [int]$inputData.toX
      $toY = [int]$inputData.toY
      $duration = 320
      if ($null -ne $inputData.durationMs) { $duration = [Math]::Max(80, [Math]::Min(5000, [int]$inputData.durationMs)) }
      $steps = 14
      $delay = [Math]::Max(8, [int]($duration / $steps))
      [void][ICCuaNative]::SetCursorPos($fromX, $fromY)
      Start-Sleep -Milliseconds 50
      [ICCuaNative]::mouse_event([uint32]0x0002, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 50
      for ($i = 1; $i -le $steps; $i++) {
        $cx = [int]($fromX + ($toX - $fromX) * $i / $steps)
        $cy = [int]($fromY + ($toY - $fromY) * $i / $steps)
        [void][ICCuaNative]::SetCursorPos($cx, $cy)
        Start-Sleep -Milliseconds $delay
      }
      [ICCuaNative]::mouse_event([uint32]0x0004, 0, 0, 0, [UIntPtr]::Zero)
    }
    'scroll' {
      if ($null -ne $inputData.x -and $null -ne $inputData.y) {
        [void][ICCuaNative]::SetCursorPos([int]$inputData.x, [int]$inputData.y)
        Start-Sleep -Milliseconds 30
      }
      $delta = [Math]::Max(-2400, [Math]::Min(2400, [int]$inputData.delta))
      [ICCuaNative]::Wheel($delta)
    }
    'type' {
      $text = [string]$inputData.text
      if ($text.Length -gt 0) {
        [ICCuaNative]::TypeUnicode($text)
      }
    }
    'key' {
      Send-KeyCombo ([string]$inputData.keys)
    }
    'focus' {
      $handle = [IntPtr][int64]$inputData.id
      [void][ICCuaNative]::ShowWindow($handle, 9)
      [void][ICCuaNative]::SetForegroundWindow($handle)
      Start-Sleep -Milliseconds 100
      $result.focused = ([int64][ICCuaNative]::GetForegroundWindow() -eq [int64]$handle)
    }
    'elements' {
      $root = $null
      if ($null -ne $inputData.id) {
        try { $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][int64]$inputData.id) } catch {}
      }
      if ($null -eq $root) {
        try { $root = [System.Windows.Automation.AutomationElement]::FocusedElement } catch {}
      }
      if ($null -eq $root) { $root = [System.Windows.Automation.AutomationElement]::RootElement }
      $maxElements = 120
      if ($null -ne $inputData.maxElements) { $maxElements = [Math]::Max(1, [Math]::Min(400, [int]$inputData.maxElements)) }
      $maxDepth = 6
      if ($null -ne $inputData.maxDepth) { $maxDepth = [Math]::Max(0, [Math]::Min(12, [int]$inputData.maxDepth)) }
      $items = New-Object System.Collections.Generic.List[object]
      $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
      function Walk-Uia([System.Windows.Automation.AutomationElement]$element, [int]$depth) {
        if ($null -eq $element -or $items.Count -ge $maxElements) { return }
        try {
          $name = [string]$element.Current.Name
          $autoId = [string]$element.Current.AutomationId
          $controlType = [string]$element.Current.ControlType.ProgrammaticName
          if ($controlType.StartsWith('ControlType.')) { $controlType = $controlType.Substring(12) }
          $className = [string]$element.Current.ClassName
          $enabled = [bool]$element.Current.IsEnabled
          $offscreen = [bool]$element.Current.IsOffscreen
          $rect = $element.Current.BoundingRectangle
          $x = 0; $y = 0; $w = 0; $h = 0
          if (-not [double]::IsNaN($rect.X)) { $x = [int]$rect.X }
          if (-not [double]::IsNaN($rect.Y)) { $y = [int]$rect.Y }
          if (-not [double]::IsNaN($rect.Width)) { $w = [int]$rect.Width }
          if (-not [double]::IsNaN($rect.Height)) { $h = [int]$rect.Height }
          if ($depth -gt 0 -or $name -or $autoId) {
            [void]$items.Add([pscustomobject]@{
              name = $name
              automationId = $autoId
              controlType = $controlType
              className = $className
              enabled = $enabled
              offscreen = $offscreen
              x = $x
              y = $y
              width = $w
              height = $h
              depth = [int]$depth
            })
          }
        } catch { }
        if ($depth -ge $maxDepth) { return }
        $child = $null
        try { $child = $walker.GetFirstChild($element) } catch {}
        while ($null -ne $child -and $items.Count -lt $maxElements) {
          Walk-Uia $child ($depth + 1)
          $next = $null
          try { $next = $walker.GetNextSibling($child) } catch {}
          $child = $next
        }
      }
      Walk-Uia $root 0
      $result.elements = $items
    }
    'invoke' {
      $target = Select-UiaTarget
      $used = $null
      try {
        $pattern = $target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        $pattern.Invoke()
        $used = 'Invoke'
      } catch {}
      if ($null -eq $used) {
        try {
          $pattern = $target.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
          $pattern.Toggle()
          $used = 'Toggle'
        } catch {}
      }
      if ($null -eq $used) {
        try {
          $pattern = $target.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
          $pattern.Select()
          $used = 'Select'
        } catch {}
      }
      if ($null -eq $used) { throw '目标元素不支持 Invoke/Toggle/Select 模式' }
      $result.matched = Get-UiaMatched $target
      $result.pattern = $used
    }
    'toggle' {
      $target = Select-UiaTarget
      $pattern = $target.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
      $pattern.Toggle()
      $result.matched = Get-UiaMatched $target
      $result.pattern = 'Toggle'
    }
    'select' {
      $target = Select-UiaTarget
      $pattern = $target.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
      $pattern.Select()
      $result.matched = Get-UiaMatched $target
      $result.pattern = 'Select'
    }
    'set_value' {
      $target = Select-UiaTarget
      $pattern = $target.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
      if ($pattern.Current.IsReadOnly) { throw '目标输入框为只读' }
      $pattern.SetValue([string]$inputData.text)
      $result.matched = Get-UiaMatched $target
      $result.pattern = 'Value'
    }
    default { throw ('未知的电脑操控操作：' + $action) }
  }
} catch {
  $result.ok = $false
  $result.error = $_.Exception.Message
}
$result | ConvertTo-Json -Depth 6 -Compress
"##;

fn ensure_enabled() -> BackendResult<()> {
    if !super::general_settings::is_computer_use_enabled() {
        return Err(BackendError::validation(
            "已在「设置 → 操作电脑」中关闭「操作电脑」",
            Value::Null,
        ));
    }
    Ok(())
}

fn validate_action(action: &str, args: &mut Value) -> BackendResult<()> {
    match action {
        "windows" | "screenshot" | "elements" => Ok(()),
        "invoke" | "toggle" | "select" | "set_value" => {
            let has_selector = ["name", "automationId", "controlType", "className"]
                .iter()
                .any(|key| {
                    args.get(*key)
                        .and_then(Value::as_str)
                        .is_some_and(|value| !value.trim().is_empty())
                });
            if !has_selector {
                return Err(BackendError::validation(
                    "需要 name / automationId / controlType / className 之一作为元素选择条件",
                    Value::Null,
                ));
            }
            if action == "set_value" {
                let text = args.get("text").and_then(Value::as_str).unwrap_or("");
                if text.chars().count() > MAX_TYPE_CHARS {
                    return Err(BackendError::validation(
                        "单次输入文本超出 20000 字符上限",
                        Value::Null,
                    ));
                }
            }
            Ok(())
        }
        "click" => {
            let x = args.get("x").and_then(Value::as_i64);
            let y = args.get("y").and_then(Value::as_i64);
            if x.is_none() || y.is_none() {
                return Err(BackendError::validation("click 需要整数坐标 x / y", Value::Null));
            }
            Ok(())
        }
        "move" => {
            if args.get("x").and_then(Value::as_i64).is_none()
                || args.get("y").and_then(Value::as_i64).is_none()
            {
                return Err(BackendError::validation("move 需要整数坐标 x / y", Value::Null));
            }
            Ok(())
        }
        "drag" => {
            for key in ["fromX", "fromY", "toX", "toY"] {
                if args.get(key).and_then(Value::as_i64).is_none() {
                    return Err(BackendError::validation(
                        "drag 需要整数坐标 fromX / fromY / toX / toY",
                        Value::Null,
                    ));
                }
            }
            Ok(())
        }
        "scroll" => {
            if args.get("delta").and_then(Value::as_i64).is_none() {
                return Err(BackendError::validation("scroll 需要整数 delta", Value::Null));
            }
            Ok(())
        }
        "type" => {
            let text = args.get("text").and_then(Value::as_str).unwrap_or("");
            if text.chars().count() > MAX_TYPE_CHARS {
                return Err(BackendError::validation(
                    "单次输入文本超出 20000 字符上限",
                    Value::Null,
                ));
            }
            Ok(())
        }
        "key" => {
            let keys = args.get("keys").and_then(Value::as_str).unwrap_or("").trim();
            if keys.is_empty() {
                return Err(BackendError::validation("key 需要非空 keys（如 CTRL+S）", Value::Null));
            }
            if !keys
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '+')
            {
                return Err(BackendError::validation(
                    "keys 仅支持字母、数字与 + 连接符",
                    Value::Null,
                ));
            }
            Ok(())
        }
        "focus" => {
            if args.get("id").and_then(Value::as_i64).is_none() {
                return Err(BackendError::validation("focus 需要窗口 id", Value::Null));
            }
            Ok(())
        }
        _ => Err(BackendError::validation(
            format!("不支持的电脑操控操作：{action}"),
            json!({ "action": action }),
        )),
    }
}

#[cfg(not(windows))]
async fn run_cua(action: &str, args: Value) -> BackendResult<Value> {
    let _ = (action, args);
    Err(BackendError::validation(
        "电脑操控目前仅支持 Windows 系统",
        Value::Null,
    ))
}

#[cfg(windows)]
async fn run_cua(action: &str, args: Value) -> BackendResult<Value> {
    use base64::Engine as _;
    use tokio::process::Command;

    let encoded_script = {
        let mut bytes = Vec::with_capacity(CUA_SCRIPT.len() * 2);
        for unit in CUA_SCRIPT.encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        base64::engine::general_purpose::STANDARD.encode(bytes)
    };
    let payload = {
        let mut object = match args {
            Value::Object(map) => map,
            Value::Null => serde_json::Map::new(),
            _ => {
                return Err(BackendError::validation(
                    "电脑操控参数必须是 JSON 对象",
                    Value::Null,
                ));
            }
        };
        object.insert("action".to_string(), Value::String(action.to_string()));
        Value::Object(object)
    };
    use tokio::io::AsyncWriteExt as _;
    let mut command = Command::new("powershell.exe");
    command
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-STA",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            &encoded_script,
        ])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .creation_flags(0x0800_0000);
    let payload_bytes = base64::engine::general_purpose::STANDARD.encode(payload.to_string().as_bytes());
    let output = tokio::time::timeout(std::time::Duration::from_secs(45), async {
        let mut child = command.spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(payload_bytes.as_bytes()).await?;
        }
        child.wait_with_output().await
    })
    .await
    .map_err(|_| BackendError::protocol("电脑操控执行超时", Value::Null))?
    .map_err(|error| BackendError::protocol(format!("无法启动系统脚本：{error}"), Value::Null))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    if !output.status.success() {
        let stderr = truncate(&String::from_utf8_lossy(&output.stderr), 400);
        return Err(BackendError::protocol(
            format!("电脑操控脚本执行失败：{stderr}"),
            json!({ "action": action }),
        ));
    }
    let json_line = stdout
        .lines()
        .rev()
        .map(|line| line.trim().trim_start_matches('\u{feff}'))
        .find(|line| line.starts_with('{'))
        .unwrap_or("");
    if json_line.is_empty() {
        return Err(BackendError::protocol(
            "电脑操控脚本未返回结果",
            json!({ "action": action, "stdout": truncate(&stdout, 400) }),
        ));
    }
    let value: Value = serde_json::from_str(json_line).map_err(|error| {
        BackendError::protocol(
            format!("电脑操控结果解析失败：{error}"),
            json!({ "action": action }),
        )
    })?;
    if value.get("ok").and_then(Value::as_bool) == Some(false) {
        let message = value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("电脑操控执行失败")
            .to_string();
        return Err(BackendError::protocol(message, json!({ "action": action })));
    }
    Ok(value)
}
fn truncate(value: &str, limit: usize) -> String {
    value.chars().take(limit).collect()
}

/// 统一电脑操控入口：action 为固定白名单，args 为动作参数。
#[tauri::command]
pub async fn desktop_computer_use(
    app: tauri::AppHandle,
    action: String,
    args: Option<Value>,
) -> CommandResult<Value> {
    ensure_enabled().command()?;
    let action = action.trim().to_ascii_lowercase();
    let mut args = args.unwrap_or(Value::Null);
    if args.is_null() {
        args = json!({});
    }
    validate_action(&action, &mut args).command()?;
    if action == "screenshot" {
        let dir = app
            .path()
            .app_local_data_dir()
            .map_err(|error| BackendError::Conflict(error.to_string()))
            .map(|root| root.join("desktop-agent").join("computer-use"))
            .command()?;
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(BackendError::from)
            .command()?;
        let path = dir.join(format!("screenshot-{}.png", uuid::Uuid::new_v4().simple()));
        let Some(object) = args.as_object_mut() else {
            return Err(BackendError::validation("截图参数必须是 JSON 对象", Value::Null)).command();
        };
        object.insert("path".to_string(), Value::String(path.to_string_lossy().into_owned()));
    }
    run_cua(&action, args).await.command()
}
