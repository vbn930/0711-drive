# Keeps the display and the PC awake until stdin sends "stop" or closes, and
# prints evidence as JSON lines. Used by display-guard.mjs. The request belongs to
# this process, so Windows drops it when the process ends. No power setting changes.
param([switch]$Wake)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class DisplayGuard {
  const uint CONTINUOUS = 0x80000000, SYSTEM = 1, DISPLAY = 2;
  delegate uint Callback(IntPtr context, uint type, IntPtr setting);
  [StructLayout(LayoutKind.Sequential)] struct Subscribe { public Callback Function; public IntPtr Context; }
  [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
  [DllImport("powrprof.dll")] static extern uint PowerSettingRegisterNotification(ref Guid setting, uint flags, ref Subscribe recipient, out IntPtr handle);
  [DllImport("powrprof.dll")] static extern uint PowerSettingUnregisterNotification(IntPtr handle);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
  static Subscribe subscription; // keeps the native callback alive
  static volatile int display = -1;
  static readonly object gate = new object();
  static long Now() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }
  static void Emit(string type, string rest) {
    lock (gate) { Console.Out.WriteLine("{\"type\":\"" + type + "\",\"unixTimeMs\":" + Now() + rest + "}"); Console.Out.Flush(); }
  }
  static string Locked() { return Process.GetProcessesByName("LogonUI").Length > 0 ? "true" : "false"; }
  public static void Run(bool wake) {
    // GUID_CONSOLE_DISPLAY_STATE: 0 off, 1 on, 2 dimmed. Windows reports the current value at once.
    var setting = new Guid("6fe69556-704a-47a0-8f24-c28d936fda47");
    subscription.Function = delegate(IntPtr c, uint t, IntPtr p) {
      if (p != IntPtr.Zero && Marshal.ReadInt32(p, 16) >= 4) { display = Marshal.ReadInt32(p, 20); Emit("display", ",\"state\":" + display); }
      return 0;
    };
    IntPtr handle;
    uint error = PowerSettingRegisterNotification(ref setting, 2, ref subscription, out handle);
    bool held = SetThreadExecutionState(CONTINUOUS | SYSTEM | DISPLAY) != 0;
    if (wake) { mouse_event(1, 1, 0, 0, UIntPtr.Zero); mouse_event(1, -1, 0, 0, UIntPtr.Zero); }
    var stop = new ManualResetEvent(false);
    var reader = new Thread(delegate() { string line; while ((line = Console.In.ReadLine()) != null && line != "stop") { } stop.Set(); });
    reader.IsBackground = true; reader.Start();
    for (int i = 0; i < 20 && display < 0; i++) Thread.Sleep(100);
    Emit("ready", ",\"held\":" + (held ? "true" : "false") + ",\"registerError\":" + error + ",\"state\":" + display + ",\"locked\":" + Locked());
    while (!stop.WaitOne(1000)) Emit("beat", ",\"state\":" + display + ",\"locked\":" + Locked());
    SetThreadExecutionState(CONTINUOUS);
    if (error == 0) PowerSettingUnregisterNotification(handle);
    Emit("released", ",\"state\":" + display);
  }
}
'@
$from = Get-Date
[DisplayGuard]::Run($Wake)
# 506/507: Modern Standby start/end. 42/107: classic sleep/resume.
$filter = @{LogName='System'; ProviderName='Microsoft-Windows-Kernel-Power'; Id=506,507,42,107; StartTime=$from}
try {
  $rows = @(Get-WinEvent -FilterHashtable $filter -ErrorAction Stop | ForEach-Object {
    @{id=$_.Id; unixTimeMs=([DateTimeOffset]$_.TimeCreated).ToUnixTimeMilliseconds()} })
  $result = @{type='events'; ok=$true; events=$rows}
} catch {
  $none = $_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*'
  $result = @{type='events'; ok=$none; events=@(); error=$(if ($none) {$null} else {"$_"})}
}
[Console]::Out.WriteLine((ConvertTo-Json $result -Compress -Depth 4))
