# Low-overhead global keyboard hook (WH_KEYBOARD_LL) printing Windows VK code on fresh keydown.
Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public static class KeyHook {
  private const int WH_KEYBOARD_LL = 13;
  private const int WM_KEYDOWN = 0x0100;
  private const int WM_SYSKEYDOWN = 0x0104;
  private const int WM_KEYUP = 0x0101;
  private const int WM_SYSKEYUP = 0x0105;

  private delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
  private static HookProc _proc = Callback;
  private static IntPtr _hook = IntPtr.Zero;
  private static readonly bool[] _down = new bool[256];

  [DllImport("user32.dll", SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, HookProc lpfn, IntPtr hMod, uint dwThreadId);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool UnhookWindowsHookEx(IntPtr hhk);

  [DllImport("user32.dll")]
  private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("kernel32.dll", CharSet = CharSet.Auto)]
  private static extern IntPtr GetModuleHandle(string lpModuleName);

  private static IntPtr Callback(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode >= 0) {
      int msg = wParam.ToInt32();
      int vk = Marshal.ReadInt32(lParam);
      if (vk >= 0 && vk < 256) {
        if (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN) {
          if (!_down[vk]) {
            _down[vk] = true;
            Console.WriteLine(vk);
            Console.Out.Flush();
          }
        } else if (msg == WM_KEYUP || msg == WM_SYSKEYUP) {
          _down[vk] = false;
        }
      }
    }
    return CallNextHookEx(_hook, nCode, wParam, lParam);
  }

  public static void Run() {
    using (var p = Process.GetCurrentProcess())
    using (var m = p.MainModule) {
      _hook = SetWindowsHookEx(WH_KEYBOARD_LL, _proc, GetModuleHandle(m.ModuleName), 0);
    }
    if (_hook == IntPtr.Zero) return;
    try {
      Application.Run();
    } finally {
      UnhookWindowsHookEx(_hook);
    }
  }
}
"@ -ReferencedAssemblies System.Windows.Forms

[KeyHook]::Run()
