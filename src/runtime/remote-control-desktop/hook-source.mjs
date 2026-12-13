// 桌面宿主的「真人输入」钩子（C# 源码，原样文本）。
//
// 做两件事：
//   · 物理 Esc 急停——agent 正在动手、或刚动完手的那几秒里，用户在键盘上按下 Esc，立刻叫停；
//   · 记下用户自己按键 / 点击的次数——上层据此提醒「截图之后用户自己动过，画面可能已经变了」，
//     打字途中用户也在敲键盘时停下，免得两边的字搅在一起。
// 低级钩子里每个事件都带「是不是程序注入的」标志，所以 agent 自己发的 Esc、自己点的鼠标不算数。
// 钩子只看不拦：事件原样放行，也不记录按了什么键（只有 Esc 与否）。
//
// 单独放一个文件、由宿主在运行时现编译：安全软件若把它当成键盘监听拦下，失败的只是这一块，
// 截图、点击、输入照常能用（那时没有 Esc 急停，状态条上的「停止」与全局快捷键仍在）。
export const HOOK_SOURCE = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class RcHook {
  delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SetWindowsHookEx(int id, HookProc cb, IntPtr hMod, uint tid);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr wParam, IntPtr lParam);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
  static HookProc kcb, mcb; static IntPtr kh, mh; static Thread th;
  public static volatile bool Started, Ready, EscOn, Acting;
  public static int Keys, Clicks;
  static long actEnd, stopUntil;
  // 验证用：把程序注入的输入也当成真人的（真人按键没法由程序模拟出来）。只认环境变量，正常运行时恒为 false
  static readonly bool testMode = Environment.GetEnvironmentVariable("BRIDGE_DESKTOP_HOOK_TEST") == "1";
  static readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
  static long Now() { return clock.ElapsedMilliseconds; }
  public static int KeyCount() { return Keys; }
  public static bool Stopped() { return Now() < Interlocked.Read(ref stopUntil); }
  public static void Begin() { Acting = true; }
  public static void End() { Acting = false; Interlocked.Exchange(ref actEnd, Now()); }
  // 钩子回调跑在装它的那个线程上，那个线程必须一直在取消息：单开一个只干这件事的线程
  public static void Start() {
    if (th != null) return;
    th = new Thread(() => {
      try {
        kcb = K; mcb = M; IntPtr mod = GetModuleHandle(null);
        kh = SetWindowsHookEx(13, kcb, mod, 0);
        mh = SetWindowsHookEx(14, mcb, mod, 0);
        Ready = kh != IntPtr.Zero && mh != IntPtr.Zero;
      } catch { Ready = false; }
      Started = true;
      if (Ready) System.Windows.Forms.Application.Run();
    });
    th.IsBackground = true; th.SetApartmentState(ApartmentState.STA); th.Start();
  }
  // 回调里只读两个整数、改几个字段：系统给低级钩子的时间很短，拖久了会卡住所有人的输入
  static IntPtr K(int code, IntPtr w, IntPtr l) {
    if (code >= 0) {
      int m = w.ToInt32();
      if ((m == 0x100 || m == 0x104) && (testMode || (Marshal.ReadInt32(l, 8) & 0x10) == 0)) {
        Interlocked.Increment(ref Keys);
        if (Marshal.ReadInt32(l, 0) == 0x1B && EscOn) {
          long now = Now(), end = Interlocked.Read(ref actEnd);
          if ((Acting || (end > 0 && now - end < 10000)) && now >= Interlocked.Read(ref stopUntil)) {
            Interlocked.Exchange(ref stopUntil, now + 20000);
            ThreadPool.QueueUserWorkItem(_ => { try { Console.Out.WriteLine("{\"evt\":\"stopped\",\"reason\":\"esc\"}"); } catch { } });
          }
        }
      }
    }
    return CallNextHookEx(kh, code, w, l);
  }
  static IntPtr M(int code, IntPtr w, IntPtr l) {
    if (code >= 0) {
      int m = w.ToInt32();
      if ((m == 0x201 || m == 0x204 || m == 0x207) && (testMode || (Marshal.ReadInt32(l, 12) & 0x01) == 0)) Interlocked.Increment(ref Clicks);
    }
    return CallNextHookEx(mh, code, w, l);
  }
}
`;
