// 桌面控制的常驻 PowerShell 宿主脚本（原样文本，由 ensureScript 落盘后拉起）。

// 常驻 PS 宿主脚本（落盘带 BOM，见 ensureScript）；stdin/stdout 设 UTF-8 以正确收发中文。
// 协议：node 每行一条 {id,op,...}；宿主每行回一条 {id,ok,...}。
export const PS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public class RcDesk {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr extra);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc cb, IntPtr extra);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int x, int y, int w, int h, bool repaint);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [DllImport("user32.dll")] public static extern short VkKeyScan(char ch);
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }

  public static IntPtr[] Windows() {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => { if (IsWindowVisible(h)) list.Add(h); return true; }, IntPtr.Zero);
    return list.ToArray();
  }
  public static void Dpi() {
    // per-monitor v2：多屏不同缩放时窗口矩形/截图/光标也都是物理像素；老系统退回 system-aware
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch {}
    SetProcessDPIAware();
  }
  // 官方 Jz：在 token 预算内取最大的等比尺寸
  static int Tok(int w, int h, int px) { return ((w - 1) / px + 1) * ((h - 1) / px + 1); }
  public static int[] Fit(int w, int h, int px, int maxPx, int maxTok) {
    if (w <= maxPx && h <= maxPx && Tok(w, h, px) <= maxTok) return new int[] { w, h };
    bool swap = h > w; if (swap) { int t = w; w = h; h = t; }
    double r = (double)w / h; int lo = 1, hi = w;
    while (lo + 1 < hi) { int m = (lo + hi) / 2; int mh = Math.Max((int)Math.Round(m / r), 1); if (m <= maxPx && Tok(m, mh, px) <= maxTok) lo = m; else hi = m; }
    int rw = lo, rh = Math.Max((int)Math.Round(lo / r), 1);
    return swap ? new int[] { rh, rw } : new int[] { rw, rh };
  }

  static INPUT Key(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.U.ki.wVk = vk; i.U.ki.wScan = scan; i.U.ki.dwFlags = flags; return i; }
  static INPUT Mouse(uint flags, int data) { var i = new INPUT(); i.type = 0; i.U.mi.dwFlags = flags; i.U.mi.mouseData = (uint)data; return i; }
  static void Send(List<INPUT> list) {
    if (list.Count == 0) return;
    uint n = SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
    if (n != list.Count) throw new Exception("SendInput was blocked (" + n + "/" + list.Count + "); the target may be elevated or the desktop is locked");
  }
  static bool Extended(ushort vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x6F || vk == 0x90 || vk == 0xA3 || vk == 0xA5; }

  // Unicode 直输（KEYEVENTF_UNICODE）：不经过输入法、不碰剪贴板，中文/emoji 都行；换行/Tab 走真按键。
  // 逐字发、字间停 delayMs：新版记事本这类 WinUI/XAML 文本框是异步处理 VK_PACKET 的，成批突发会丢字、重复、乱序；
  // 换行/Tab 前后多停 30ms（回车常触发自动缩进、补全）；代理对（emoji 等）两个码元放进同一次 SendInput
  public static int TypeText(string s, int delayMs) {
    int sent = 0, gap = Math.Max(0, Math.Min(200, delayMs));
    TypeInterrupted = false;
    int k0 = HumanKeys != null ? HumanKeys() : 0;
    for (int i = 0; i < s.Length; i++) {
      if (Stopped()) throw new Exception("ESC_STOP");
      // 用户自己正在敲键盘：再打下去两边的字会搅在一起，停在这里
      if (HumanKeys != null && HumanKeys() != k0) { TypeInterrupted = true; break; }
      char c = s[i];
      if (c == '\r') { if (i + 1 < s.Length && s[i + 1] == '\n') continue; c = '\n'; }
      var l = new List<INPUT>();
      bool real = c == '\n' || c == '\t';
      if (real) { ushort vk = (ushort)(c == '\n' ? 0x0D : 0x09); l.Add(Key(vk, 0, 0)); l.Add(Key(vk, 0, 2)); Thread.Sleep(30); }
      else {
        l.Add(Key(0, c, 4)); l.Add(Key(0, c, 4 | 2));
        if (char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1])) { char d = s[++i]; l.Add(Key(0, d, 4)); l.Add(Key(0, d, 4 | 2)); }
      }
      Send(l); sent++;
      if (real) Thread.Sleep(30);
      if (gap > 0 && i + 1 < s.Length) Thread.Sleep(gap);
    }
    return sent;
  }
  // 组合键：mods 依次按下、主键按下抬起、mods 逆序抬起
  public static void Chord(ushort[] mods, ushort key) {
    var l = new List<INPUT>();
    foreach (var m in mods) l.Add(Key(m, 0, Extended(m) ? 1u : 0u));
    if (key != 0) { uint f = Extended(key) ? 1u : 0u; l.Add(Key(key, 0, f)); l.Add(Key(key, 0, f | 2)); }
    for (int i = mods.Length - 1; i >= 0; i--) l.Add(Key(mods[i], 0, (Extended(mods[i]) ? 1u : 0u) | 2));
    Send(l);
  }
  public static void Click(string button, int count) {
    uint down = 0x0002, up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; } else if (button == "middle") { down = 0x0020; up = 0x0040; }
    for (int i = 0; i < Math.Max(1, count); i++) { var l = new List<INPUT>(); l.Add(Mouse(down, 0)); l.Add(Mouse(up, 0)); Send(l); Thread.Sleep(35); }
  }
  public static void Wheel(int notches) { var l = new List<INPUT>(); l.Add(Mouse(0x0800, notches * 120)); Send(l); }
  // 横向滚轮（MOUSEEVENTF_HWHEEL）：正＝向右
  public static void WheelH(int notches) { var l = new List<INPUT>(); l.Add(Mouse(0x01000, notches * 120)); Send(l); }

  // —— 急停与真人输入（钩子在另一份程序集里，装上后把这两个委托接过来；没装上就是 null）——
  public static Func<bool> StopCheck;
  public static Func<int> HumanKeys;
  public static bool Stopped() { return StopCheck != null && StopCheck(); }
  public static bool TypeInterrupted;

  // —— 拖拽：按下 → 沿折线挪 → 抬起。挪动用带绝对坐标的 SendInput（很多程序的拖放只认真实的鼠标移动输入）——
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  static void MoveAbs(int x, int y) {
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    if (vw < 2 || vh < 2) { SetCursorPos(x, y); return; }
    var i = new INPUT(); i.type = 0;
    i.U.mi.dx = (int)Math.Round((x - vx) * 65535.0 / (vw - 1)); i.U.mi.dy = (int)Math.Round((y - vy) * 65535.0 / (vh - 1));
    i.U.mi.dwFlags = 0x0001 | 0x8000 | 0x4000;
    var l = new List<INPUT>(); l.Add(i);
    try { Send(l); } catch { SetCursorPos(x, y); }
  }
  static void Buttons(string button, out uint down, out uint up) {
    down = 0x0002; up = 0x0004;
    if (button == "right") { down = 0x0008; up = 0x0010; } else if (button == "middle") { down = 0x0020; up = 0x0040; }
  }
  // pts＝屏幕坐标 x,y,x,y…（至少两个点）
  public static void Drag(int[] pts, string button, int stepMs) {
    uint down, up; Buttons(button, out down, out up);
    SetCursorPos(pts[0], pts[1]); Thread.Sleep(60);
    var l = new List<INPUT>(); l.Add(Mouse(down, 0)); Send(l); Thread.Sleep(90);
    try {
      for (int k = 2; k + 1 < pts.Length; k += 2) {
        int x0 = pts[k - 2], y0 = pts[k - 1], x1 = pts[k], y1 = pts[k + 1];
        double d = Math.Sqrt((double)(x1 - x0) * (x1 - x0) + (double)(y1 - y0) * (y1 - y0));
        int n = (int)Math.Max(6, Math.Min(60, d / 14));
        for (int s = 1; s <= n; s++) {
          if (Stopped()) throw new Exception("ESC_STOP");
          MoveAbs((int)Math.Round(x0 + (x1 - x0) * (double)s / n), (int)Math.Round(y0 + (y1 - y0) * (double)s / n));
          Thread.Sleep(Math.Max(4, stepMs));
        }
      }
      Thread.Sleep(90);
    } finally { var u = new List<INPUT>(); u.Add(Mouse(up, 0)); try { Send(u); } catch {} }
  }

  // —— 后台投递：鼠标消息直接投给目标窗口里落点处最深的子窗口。不动真鼠标、不换前台，窗口被挡住也照投 ——
  [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr parent, POINT p, uint flags);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr64(IntPtr h, int idx);
  [DllImport("user32.dll", EntryPoint="GetWindowLongW")] static extern int GetWindowLong32(IntPtr h, int idx);
  public static long StyleOf(IntPtr h, int idx) { return IntPtr.Size == 8 ? GetWindowLongPtr64(h, idx).ToInt64() : GetWindowLong32(h, idx); }
  public static IntPtr DeepChild(IntPtr top, int sx, int sy) {
    IntPtr cur = top;
    for (int i = 0; i < 32; i++) {
      var p = new POINT(); p.X = sx; p.Y = sy; ScreenToClient(cur, ref p);
      IntPtr c = ChildWindowFromPointEx(cur, p, 0x0001 | 0x0002 | 0x0004);
      if (c == IntPtr.Zero || c == cur) break;
      cur = c;
    }
    // Chromium / Electron：盖在最上面的「Intermediate D3D Window」只负责出图，鼠标消息要给旁边的渲染宿主
    if (ClassOf(cur) == "Intermediate D3D Window") {
      IntPtr host = IntPtr.Zero, par = GetParent(cur);
      if (par != IntPtr.Zero) EnumChildWindows(par, (c, x) => { if (ClassOf(c) == "Chrome_RenderWidgetHostHWND") { host = c; return false; } return true; }, IntPtr.Zero);
      cur = host != IntPtr.Zero ? host : (par != IntPtr.Zero ? par : cur);
    }
    return cur;
  }
  public static int[] ToClient(IntPtr h, int sx, int sy) { var p = new POINT(); p.X = sx; p.Y = sy; ScreenToClient(h, ref p); return new int[] { p.X, p.Y }; }
  static IntPtr LP(int x, int y) { return new IntPtr((y << 16) | (x & 0xFFFF)); }
  static void BgButtons(string button, out uint down, out uint up, out uint dbl, out int mk) {
    down = 0x201; up = 0x202; dbl = 0x203; mk = 1;
    if (button == "right") { down = 0x204; up = 0x205; dbl = 0x206; mk = 2; } else if (button == "middle") { down = 0x207; up = 0x208; dbl = 0x209; mk = 0x10; }
  }
  public static void BgMove(IntPtr h, int cx, int cy) { PostMessage(h, 0x200, IntPtr.Zero, LP(cx, cy)); }
  public static void BgClick(IntPtr h, int cx, int cy, string button, int count) {
    uint down, up, dbl; int mk; BgButtons(button, out down, out up, out dbl, out mk);
    IntPtr lp = LP(cx, cy);
    PostMessage(h, 0x200, IntPtr.Zero, lp); Thread.Sleep(25);
    for (int i = 0; i < Math.Max(1, count); i++) {
      PostMessage(h, (i % 2 == 1) ? dbl : down, new IntPtr(mk), lp); Thread.Sleep(25);
      PostMessage(h, up, IntPtr.Zero, lp); Thread.Sleep(35);
    }
  }
  // 滚轮消息的坐标是屏幕坐标
  public static void BgWheel(IntPtr h, int sx, int sy, int v, int hz) {
    if (v != 0) PostMessage(h, 0x20A, new IntPtr((v * 120) << 16), LP(sx, sy));
    if (hz != 0) PostMessage(h, 0x20E, new IntPtr((hz * 120) << 16), LP(sx, sy));
  }
  // pts＝该子窗口的客户区坐标 x,y,x,y…
  public static void BgDrag(IntPtr h, int[] pts, string button, int stepMs) {
    uint down, up, dbl; int mk; BgButtons(button, out down, out up, out dbl, out mk);
    PostMessage(h, 0x200, IntPtr.Zero, LP(pts[0], pts[1])); Thread.Sleep(25);
    PostMessage(h, down, new IntPtr(mk), LP(pts[0], pts[1])); Thread.Sleep(60);
    int lx = pts[0], ly = pts[1];
    try {
      for (int k = 2; k + 1 < pts.Length; k += 2) {
        int x0 = pts[k - 2], y0 = pts[k - 1], x1 = pts[k], y1 = pts[k + 1];
        double d = Math.Sqrt((double)(x1 - x0) * (x1 - x0) + (double)(y1 - y0) * (y1 - y0));
        int n = (int)Math.Max(6, Math.Min(60, d / 14));
        for (int s = 1; s <= n; s++) {
          if (Stopped()) throw new Exception("ESC_STOP");
          lx = (int)Math.Round(x0 + (x1 - x0) * (double)s / n); ly = (int)Math.Round(y0 + (y1 - y0) * (double)s / n);
          PostMessage(h, 0x200, new IntPtr(mk), LP(lx, ly)); Thread.Sleep(Math.Max(4, stepMs));
        }
      }
      Thread.Sleep(60);
    } finally { PostMessage(h, up, IntPtr.Zero, LP(lx, ly)); }
  }
  // 字符消息必须走 W 版：A 版会把字符码按系统 ANSI 码页再转一遍，中文变乱码
  [DllImport("user32.dll", EntryPoint="PostMessageW")] static extern bool PostW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  // 后台打字：字符消息投给目标窗口线程里拿着键盘焦点的那个控件（没有就投给窗口自己）
  public static IntPtr FocusChild(IntPtr top) {
    uint pid; uint tid = GetWindowThreadProcessId(top, out pid);
    var gi = new GUITHREADINFO(); gi.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
    if (tid != 0 && GetGUIThreadInfo(tid, ref gi) && gi.hwndFocus != IntPtr.Zero) return gi.hwndFocus;
    return top;
  }
  public static int BgType(IntPtr h, string s, int delayMs) {
    int sent = 0;
    for (int i = 0; i < s.Length; i++) {
      if (Stopped()) throw new Exception("ESC_STOP");
      char c = s[i];
      if (c == '\r') { if (i + 1 < s.Length && s[i + 1] == '\n') continue; c = '\n'; }
      if (c == '\n') { PostW(h, 0x100, new IntPtr(0x0D), new IntPtr(0x001C0001)); PostW(h, 0x102, new IntPtr(0x0D), new IntPtr(0x001C0001)); PostW(h, 0x101, new IntPtr(0x0D), new IntPtr(unchecked((int)0xC01C0001))); }
      else if (c == '\t') { PostW(h, 0x100, new IntPtr(0x09), new IntPtr(0x000F0001)); PostW(h, 0x102, new IntPtr(0x09), new IntPtr(0x000F0001)); PostW(h, 0x101, new IntPtr(0x09), new IntPtr(unchecked((int)0xC00F0001))); }
      else PostW(h, 0x102, new IntPtr(c), new IntPtr(1));
      sent++;
      if (delayMs > 0) Thread.Sleep(delayMs);
    }
    return sent;
  }
  // 后台按键：只发不带修饰键的单键（带 Ctrl/Alt/Shift 的组合键程序要查真实键盘状态，消息骗不过去）
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  public static void BgKey(IntPtr h, ushort vk) {
    uint sc = MapVirtualKey(vk, 0); int ext = Extended(vk) ? 0x01000000 : 0;
    PostW(h, 0x100, new IntPtr(vk), new IntPtr(1 | (int)(sc << 16) | ext)); Thread.Sleep(20);
    PostW(h, 0x101, new IntPtr(vk), new IntPtr(unchecked((int)(0xC0000001u | (sc << 16) | (uint)ext))));
  }

  // —— 显示缩放：截图默认按「逻辑像素」出图（150% 缩放的屏上一个窗口少一半多的像素），坐标换算不受影响 ——
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromRect(ref RECT r, uint flags);
  [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr mon, int type, out uint dx, out uint dy);
  public static int DpiAt(IntPtr hwnd, int x, int y, int w, int h) {
    try {
      IntPtr mon;
      if (hwnd != IntPtr.Zero) mon = MonitorFromWindow(hwnd, 2);
      else { var r = new RECT(); r.Left = x; r.Top = y; r.Right = x + w; r.Bottom = y + h; mon = MonitorFromRect(ref r, 2); }
      uint dx, dy; if (mon != IntPtr.Zero && GetDpiForMonitor(mon, 0, out dx, out dy) == 0 && dx >= 96) return (int)dx;
    } catch {}
    return 96;
  }

  // —— 窗口状态与附属弹出层 ——
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
  public class Pop { public long hwnd; public string title, cls; public int x, y, w, h; public bool owned; }
  // 目标窗口打开着的菜单、下拉、右键菜单、它名下的对话框：都是独立的顶层窗口，按窗口单独截图时拍不进主图
  public static List<Pop> Popups(IntPtr target, int max) {
    var res = new List<Pop>(); IntPtr root = Root(target); var pids = AppPids(root); uint tpid = PidOf(root);
    EnumWindows((h, l) => {
      if (res.Count >= max) return false;
      if (h == root || !IsWindowVisible(h) || IsIconic(h) || Ours(h)) return true;
      bool owned = false; IntPtr o = h;
      for (int i = 0; i < 8; i++) { o = GetWindow(o, 4); if (o == IntPtr.Zero) break; if (o == root) { owned = true; break; } }
      string cls = ClassOf(h);
      if (cls == "IME" || cls == "MSCTFIME UI" || cls == "tooltips_class32" || cls == "SysShadow") return true;
      if (!owned) {
        uint p = PidOf(h); if (p != tpid && !pids.Contains(p)) return true;
        long st = StyleOf(h, -16);
        // 同一进程里另一个带标题栏的主窗口不算弹出层
        if ((st & 0x80000000L) == 0 || (st & 0x00C00000L) == 0x00C00000L) return true;
      }
      int cloaked = 0; try { DwmGetWindowAttribute(h, 14, out cloaked, 4); } catch {}
      if (cloaked != 0) return true;
      RECT r; if (!GetWindowRect(h, out r)) return true;
      int w = r.Right - r.Left, hh = r.Bottom - r.Top; if (w < 8 || hh < 8) return true;
      var pp = new Pop(); pp.hwnd = h.ToInt64(); pp.title = Title(h); pp.cls = cls; pp.x = r.Left; pp.y = r.Top; pp.w = w; pp.h = hh; pp.owned = owned;
      res.Add(pp); return true;
    }, IntPtr.Zero);
    return res;
  }

  // —— 锁屏 / 安全桌面、目标程序的权限级别：只用来把话说清楚，不拦任何动作 ——
  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int idx, StringBuilder buf, int len, out int needed);
  // 现在收输入的桌面不是普通桌面（锁屏、UAC 安全桌面、已断开的远程会话）：真鼠标键盘送不进任何程序
  public static bool InputBlocked() {
    IntPtr d = OpenInputDesktop(0, false, 0x0001);
    if (d == IntPtr.Zero) return true;
    try { var sb = new StringBuilder(128); int need; if (!GetUserObjectInformation(d, 2, sb, 256, out need)) return false; return !string.Equals(sb.ToString(), "Default", StringComparison.OrdinalIgnoreCase); }
    finally { CloseDesktop(d); }
  }
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr proc, uint access, out IntPtr tok);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool GetTokenInformation(IntPtr tok, int cls, out int value, int len, out int ret);
  static int Elev(IntPtr proc) {
    IntPtr tok; if (!OpenProcessToken(proc, 0x0008, out tok)) return -1;
    try { int v, n; return GetTokenInformation(tok, 20, out v, 4, out n) ? (v != 0 ? 1 : 0) : -1; } finally { CloseHandle(tok); }
  }
  static int selfElev = -2;
  // 目标进程的权限比本进程高（以管理员身份运行而客户端不是）：系统会悄悄丢掉发给它的输入
  public static bool Higher(uint pid) {
    if (pid == 0) return false;
    if (selfElev == -2) selfElev = Elev(GetCurrentProcess());
    if (selfElev == 1) return false;
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return Marshal.GetLastWin32Error() == 5;
    try { int e = Elev(p); return e == 1 || (e == -1 && Marshal.GetLastWin32Error() == 5); } finally { CloseHandle(p); }
  }

  // —— 结果确认用的画面指纹 ——
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleBitmap(IntPtr dc, int w, int h);
  [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr o);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
  [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr dc, int mode);
  [DllImport("gdi32.dll")] static extern bool SetBrushOrgEx(IntPtr dc, int x, int y, IntPtr p);
  [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr d, int dx, int dy, int dw, int dh, IntPtr s, int sx, int sy, int sw, int sh, uint rop);
  [DllImport("gdi32.dll")] static extern int GetDIBits(IntPtr dc, IntPtr bmp, uint start, uint lines, byte[] bits, ref BMIH bi, uint usage);
  [StructLayout(LayoutKind.Sequential)] public struct BMIH { public uint biSize; public int biWidth; public int biHeight; public ushort biPlanes; public ushort biBitCount; public uint biCompression; public uint biSizeImage; public int biXPelsPerMeter; public int biYPelsPerMeter; public uint biClrUsed; public uint biClrImportant; }
  // 屏幕上一块区域 HALFTONE 缩成 sw x sh 的灰度图（按面积平均：光标闪烁这种细线基本被抹平，勾选框、弹窗这种块状变化留得住）
  static byte[] Shrink(IntPtr scr, IntPtr src, int x, int y, int w, int h, int sw, int sh) {
    if (w < 1 || h < 1 || sw < 1 || sh < 1) return null;
    IntPtr mem = CreateCompatibleDC(scr); IntPtr bmp = CreateCompatibleBitmap(scr, sw, sh);
    IntPtr old = SelectObject(mem, bmp);
    SetStretchBltMode(mem, 4); SetBrushOrgEx(mem, 0, 0, IntPtr.Zero);
    StretchBlt(mem, 0, 0, sw, sh, src, x, y, w, h, 0x00CC0020);
    SelectObject(mem, old);
    var bi = new BMIH(); bi.biSize = (uint)Marshal.SizeOf(typeof(BMIH)); bi.biWidth = sw; bi.biHeight = -sh; bi.biPlanes = 1; bi.biBitCount = 32;
    var buf = new byte[sw * sh * 4];
    GetDIBits(scr, bmp, 0, (uint)sh, buf, ref bi, 0);
    DeleteObject(bmp); DeleteDC(mem);
    var g = new byte[sw * sh];
    for (int i = 0; i < g.Length; i++) g[i] = (byte)((buf[i * 4] + buf[i * 4 + 1] * 6 + buf[i * 4 + 2] * 3) / 10);
    return g;
  }
  public static byte[] Sig(int x, int y, int w, int h, int sw, int sh) {
    if (w < 1 || h < 1 || sw < 1 || sh < 1) return null;
    IntPtr scr = GetDC(IntPtr.Zero);
    try { return Shrink(scr, scr, x, y, w, h, sw, sh); } finally { ReleaseDC(IntPtr.Zero, scr); }
  }
  // 后台操作时的指纹：让窗口自己画一遍（PrintWindow，不受遮挡影响），全窗一份 + 落点附近一份（lx,ly 相对窗口左上角）。
  // 画不出来回 null，上层退回按屏幕区域比
  public static byte[][] SigWin(IntPtr hwnd, int lx, int ly, int lw, int lh, int gsw, int gsh, int lsw, int lsh) {
    RECT r; if (!GetWindowRect(hwnd, out r)) return null;
    int w = r.Right - r.Left, h = r.Bottom - r.Top; if (w < 2 || h < 2 || IsIconic(hwnd)) return null;
    IntPtr scr = GetDC(IntPtr.Zero); IntPtr mem = CreateCompatibleDC(scr); IntPtr bmp = CreateCompatibleBitmap(scr, w, h);
    IntPtr old = SelectObject(mem, bmp);
    try {
      if (!PrintWindow(hwnd, mem, 2)) return null;
      byte[] g = Shrink(scr, mem, 0, 0, w, h, gsw, gsh), l = null;
      if (lw > 0 && lh > 0 && lsw > 0 && lsh > 0) {
        int x0 = Math.Max(0, Math.Min(lx, w - 1)), y0 = Math.Max(0, Math.Min(ly, h - 1));
        l = Shrink(scr, mem, x0, y0, Math.Max(1, Math.Min(lw, w - x0)), Math.Max(1, Math.Min(lh, h - y0)), lsw, lsh);
      }
      return new byte[][] { g, l };
    } finally { SelectObject(mem, old); DeleteObject(bmp); DeleteDC(mem); ReleaseDC(IntPtr.Zero, scr); }
  }
  public static int DiffCells(byte[] a, byte[] b, int thr) {
    if (a == null || b == null || a.Length != b.Length) return 0;
    int n = 0; for (int i = 0; i < a.Length; i++) if (Math.Abs(a[i] - b[i]) > thr) n++;
    return n;
  }
  // 同上，但跳过与 masks（屏幕坐标矩形 x,y,w,h,…）重叠的格子：输入光标一闪一灭不算画面变化
  public static int DiffMasked(byte[] a, byte[] b, int thr, int rx, int ry, int rw, int rh, int sw, int sh, int[] masks) {
    if (a == null || b == null || a.Length != b.Length || sw < 1 || sh < 1) return 0;
    if (masks == null || masks.Length < 4) return DiffCells(a, b, thr);
    double cw = (double)rw / sw, ch = (double)rh / sh;
    int n = 0;
    for (int yy = 0; yy < sh; yy++) for (int xx = 0; xx < sw; xx++) {
      int i = yy * sw + xx;
      if (Math.Abs(a[i] - b[i]) <= thr) continue;
      double x0 = rx + xx * cw, y0 = ry + yy * ch, x1 = x0 + cw, y1 = y0 + ch;
      bool masked = false;
      for (int m = 0; m + 3 < masks.Length && !masked; m += 4) {
        if (masks[m + 2] <= 0) continue;
        if (x0 < masks[m] + masks[m + 2] && x1 > masks[m] && y0 < masks[m + 1] + masks[m + 3] && y1 > masks[m + 1]) masked = true;
      }
      if (!masked) n++;
    }
    return n;
  }
  [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public int cbSize; public int flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint tid, ref GUITHREADINFO info);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  // 前台线程的系统输入光标（屏幕坐标，四周放宽 3px）；没有回空数组
  public static int[] Caret() {
    uint pid; uint tid = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    if (tid == 0) return new int[0];
    var gi = new GUITHREADINFO(); gi.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
    if (!GetGUIThreadInfo(tid, ref gi) || gi.hwndCaret == IntPtr.Zero) return new int[0];
    var p = new POINT(); p.X = gi.rcCaret.Left; p.Y = gi.rcCaret.Top;
    if (!ClientToScreen(gi.hwndCaret, ref p)) return new int[0];
    int w = Math.Max(1, gi.rcCaret.Right - gi.rcCaret.Left), h = Math.Max(1, gi.rcCaret.Bottom - gi.rcCaret.Top);
    return new int[] { p.X - 3, p.Y - 3, w + 6, h + 6 };
  }
  public static int[] Join(int[] a, int[] b) { var r = new int[(a == null ? 0 : a.Length) + (b == null ? 0 : b.Length)]; if (a != null) a.CopyTo(r, 0); if (b != null) b.CopyTo(r, a == null ? 0 : a.Length); return r; }
  // 有标题的可见顶层窗口句柄，排好序拼成一串：前后两串一比就知道有没有开/关窗口
  // 桌面壳自己的指示器（顶部状态条、全屏覆盖层）：不算进窗口表，它们的出现/消失不是操作的结果
  public static bool Ours(IntPtr h) { return Title(h).StartsWith("bridge-local-pc-"); }
  public static string TopKey() {
    var l = new List<long>();
    EnumWindows((h, p) => { if (IsWindowVisible(h) && GetWindowTextLength(h) > 0 && !Ours(h)) l.Add(h.ToInt64()); return true; }, IntPtr.Zero);
    l.Sort();
    return string.Join(",", l);
  }
  public static string Title(IntPtr h) { var sb = new StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }
  // 真鼠标按 easeOutCubic 滑到目标（官方 computer use 的 mouseAnimation 同一做法）：用户看得出指针往哪去了；
  // 时长按距离 140~300ms，覆盖层的 Claude 指针用同一条曲线、同一个时长画在上面
  public static int GlideMs(int x1, int y1) {
    POINT c; GetCursorPos(out c);
    double d = Math.Sqrt((double)(x1 - c.X) * (x1 - c.X) + (double)(y1 - c.Y) * (y1 - c.Y));
    return d < 6 ? 0 : (int)Math.Max(140, Math.Min(300, 110 + d * 0.09));
  }
  public static void Glide(int x1, int y1, int ms) {
    POINT c; GetCursorPos(out c);
    if (ms <= 0) { SetCursorPos(x1, y1); return; }
    var sw = System.Diagnostics.Stopwatch.StartNew();
    while (true) {
      double t = Math.Min(1.0, sw.ElapsedMilliseconds / (double)ms);
      double e = 1 - Math.Pow(1 - t, 3);
      SetCursorPos((int)Math.Round(c.X + (x1 - c.X) * e), (int)Math.Round(c.Y + (y1 - c.Y) * e));
      if (t >= 1.0) break;
      Thread.Sleep(7);
    }
  }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);

  public static IntPtr RootAt(int x, int y) {
    var p = new POINT(); p.X = x; p.Y = y;
    IntPtr h = WindowFromPoint(p);
    return h == IntPtr.Zero ? h : GetAncestor(h, 2);
  }
  // 前台锁：后台进程默认抢不到前台。先注入一个「零位移」鼠标事件让本进程成为最近输入来源（不会有任何按键副作用），
  // 不行再挂到前台线程的输入队列上借道
  public static bool Focus(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    if (GetForegroundWindow() == h) return true;
    var l = new List<INPUT>(); l.Add(Mouse(0x0001, 0)); try { Send(l); } catch {}
    SetForegroundWindow(h); BringWindowToTop(h);
    for (int i = 0; i < 10 && GetForegroundWindow() != h; i++) Thread.Sleep(15);
    if (GetForegroundWindow() == h) return true;
    uint pid; uint fg = GetWindowThreadProcessId(GetForegroundWindow(), out pid); uint me = GetCurrentThreadId();
    if (fg != 0 && fg != me) { AttachThreadInput(me, fg, true); SetForegroundWindow(h); BringWindowToTop(h); AttachThreadInput(me, fg, false); }
    for (int i = 0; i < 10 && GetForegroundWindow() != h; i++) Thread.Sleep(15);
    return GetForegroundWindow() == h;
  }

  // —— 窗口归属：按键发往哪个程序、expect 命中的是谁 ——
  public static uint PidOf(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  static Dictionary<uint, string> pnames = new Dictionary<uint, string>(); static DateTime pnamesAt = DateTime.MinValue;
  // 进程名（短时缓存：结果确认每 250ms 要把所有顶层窗口过一遍）
  public static string ProcName(uint pid) {
    if (pid == 0) return "";
    if ((DateTime.UtcNow - pnamesAt).TotalSeconds > 5) { pnames.Clear(); pnamesAt = DateTime.UtcNow; }
    string n; if (pnames.TryGetValue(pid, out n)) return n;
    try { n = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { n = ""; }
    pnames[pid] = n; return n;
  }
  static bool IsProc(uint pid, string name) { return string.Equals(ProcName(pid), name, StringComparison.OrdinalIgnoreCase); }
  // 窗口背后真正的应用进程。UWP 应用的外框窗口归 ApplicationFrameHost（所有 UWP 外框共用这一个进程），
  // 收键的内容窗口（Windows.UI.Core.CoreWindow）是外框的子窗口、属于应用自己的进程——外框要往下找一层，
  // 只比外框 pid 会把「计算器」和「设置」当成同一个程序，只比内容 pid 又会把外框和它自己的内容当成两个
  public static List<uint> AppPids(IntPtr h) {
    var l = new List<uint>(); uint p = PidOf(h);
    if (p == 0) return l;
    if (!IsProc(p, "ApplicationFrameHost")) { l.Add(p); return l; }
    EnumChildWindows(h, (c, x) => { uint q = PidOf(c); if (q != 0 && q != p && !l.Contains(q)) l.Add(q); return true; }, IntPtr.Zero);
    return l;
  }
  public static string AppName(IntPtr h) { var l = AppPids(h); return l.Count > 0 ? ProcName(l[0]) : ProcName(PidOf(h)); }
  static bool PidsMeet(IntPtr a, IntPtr b) { var x = AppPids(a); foreach (var q in AppPids(b)) if (x.Contains(q)) return true; return false; }
  static IntPtr Root(IntPtr h) { IntPtr r = GetAncestor(h, 2); return r == IntPtr.Zero ? h : r; }
  // 同一个应用的窗口：同一个窗口、同一条所有者链（另存为、打开这类附属对话框），或同一个应用进程
  public static bool SameApp(IntPtr a, IntPtr b) {
    if (a == IntPtr.Zero || b == IntPtr.Zero) return false;
    a = Root(a); b = Root(b);
    if (a == b) return true;
    IntPtr oa = GetAncestor(a, 3); if (oa != IntPtr.Zero && oa == GetAncestor(b, 3)) return true;
    return PidsMeet(a, b);
  }
  // 前台 fg 算不算目标窗口 t：规则同 SameApp，只是 explorer 一个进程同时管着桌面、任务栏和所有文件夹窗口，
  // 它只认所有者链——否则目标是某个文件夹窗口、前台是桌面也会放行
  public static bool Fits(IntPtr fg, IntPtr t) {
    if (fg == IntPtr.Zero || t == IntPtr.Zero) return false;
    IntPtr rf = Root(fg), rt = Root(t);
    if (rf == rt) return true;
    IntPtr of = GetAncestor(rf, 3); if (of != IntPtr.Zero && of == GetAncestor(rt, 3)) return true;
    if (IsProc(PidOf(rf), "explorer") || IsProc(PidOf(rt), "explorer")) return false;
    // 同一程序的两个主窗口（新版记事本、Chrome 各开两个窗口都在一个进程里；两个 UWP 外框同属 ApplicationFrameHost）：
    // 都没有所有者、类名相同就是两个窗口，键要发给目标那个——不放行，让上层切过去
    if (of == rf && GetAncestor(rt, 3) == rt && ClassOf(rf) == ClassOf(rt)) return false;
    return PidsMeet(rf, rt);
  }
  // 键盘可以转给同应用的活动窗口，指针必须更严格，不接受同进程的另一扇主窗口。
  public static bool PointerFits(IntPtr actual, IntPtr target) {
    if (actual == IntPtr.Zero || target == IntPtr.Zero || !IsWindow(target)) return false;
    if (Root(actual) == Root(target)) return true;
    // 系统下拉列表有时不在 EnumWindows 中，其所有者是组合框子窗口。
    if (ClassOf(actual) == "ComboLBox" && PidsMeet(actual, target)) {
      IntPtr owner = GetWindow(actual, 4);
      if (owner == IntPtr.Zero || Root(owner) == Root(target)) return true;
    }
    foreach (var popup in Popups(target, 16)) if (popup.hwnd == actual.ToInt64()) return true;
    return false;
  }
  static string ClassOf(IntPtr h) { var sb = new StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
  [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr h);
  // 切前台时切到目标最近激活的附属窗口：开着模态「另存为」时主窗口是禁用的，切主窗口键会被吞掉
  public static IntPtr FocusTarget(IntPtr t) {
    IntPtr r = Root(t), p = GetLastActivePopup(r);
    return p != IntPtr.Zero && p != r && IsWindowVisible(p) ? p : r;
  }
  public class WinHit { public long hwnd; public string title; public string app; public bool same; }
  // expect 的 window/gone：标题、进程名、类名里含 q 的可见顶层窗口（同 wait_for_window 的匹配）；scope 非零时标出与它同一应用的
  public static bool LaunchCandidate(IntPtr h) {
    RECT r;
    if (IsIconic(h) || !GetWindowRect(h, out r) || r.Right <= r.Left || r.Bottom <= r.Top) return false;
    int cloak = 0; try { DwmGetWindowAttribute(h, 14, out cloak, 4); } catch {}
    long ex = StyleOf(h, -20);
    return cloak == 0 && (ex & 0x08000000L) == 0 && (ex & 0x80020L) != 0x80020L;
  }
  public static List<WinHit> FindWins(string q, IntPtr scope) {
    var res = new List<WinHit>(); q = (q ?? "").ToLowerInvariant();
    if (q.Length == 0) return res;
    EnumWindows((h, x) => {
      if (!IsWindowVisible(h) || GetWindowTextLength(h) == 0 || Ours(h)) return true;
      string t = Title(h), app = AppName(h); var cb = new StringBuilder(256); GetClassName(h, cb, 256);
      if ((t + " " + ProcName(PidOf(h)) + " " + app + " " + cb.ToString()).ToLowerInvariant().Contains(q)) {
        var w = new WinHit(); w.hwnd = h.ToInt64(); w.title = t; w.app = app; w.same = scope != IntPtr.Zero && SameApp(h, scope); res.Add(w);
      }
      return true;
    }, IntPtr.Zero);
    return res;
  }
  public static ushort Vk(char c) { return (ushort)(VkKeyScan(c) & 0xFF); }
  public static bool NeedsShift(char c) { return ((VkKeyScan(c) >> 8) & 1) == 1; }
}

// —— 原生 COM UI Automation ——
// .NET 自带的 System.Windows.Automation 在这里装不上 Win32 控件代理：经典程序（Win32 对话框、WinForms）的按钮、
// 输入框、勾选框全都只显示成没有任何 pattern 的 Pane，按名字点不了、勾选状态和输入框内容也读不到、认不出密码框。
// 原生 COM 版（UIAutomationCore，Inspect.exe 用的就是它）自带这些代理，所以整层换成 COM。vtable 顺序照 UIAutomationClient.h。
[ComImport, Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUia {
  [PreserveSig] int CompareElements(IUiaEl a, IUiaEl b, out int same);
  void CompareRuntimeIds(); void GetRootElement();
  [PreserveSig] int ElementFromHandle(IntPtr hwnd, out IUiaEl el);
  [PreserveSig] int ElementFromPoint(RcDesk.POINT pt, out IUiaEl el);
  [PreserveSig] int GetFocusedElement(out IUiaEl el);
  void GetRootElementBuildCache();
  [PreserveSig] int ElementFromHandleBuildCache(IntPtr hwnd, IUiaCache req, out IUiaEl el);
  void ElementFromPointBuildCache(); void GetFocusedElementBuildCache(); void CreateTreeWalker();
  [PreserveSig] int get_ControlViewWalker(out IUiaWalker w);
  void get_ContentViewWalker(); void get_RawViewWalker(); void get_RawViewCondition();
  [PreserveSig] int get_ControlViewCondition(out IUiaCond cond);
  void get_ContentViewCondition();
  [PreserveSig] int CreateCacheRequest(out IUiaCache req);
}
[ComImport, Guid("352ffba8-0973-437c-a61f-f64cafd81df9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaCond { }
// 缓存请求：一次跨进程调用把一个元素和它所有子项的属性一起取回来（逐个属性现取要多出十几倍的往返）
[ComImport, Guid("b32a92b5-bc25-4078-9c08-d7ee95c48e03"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaCache {
  [PreserveSig] int AddProperty(int id);
  [PreserveSig] int AddPattern(int id);
  void Clone(); void get_TreeScope();
  [PreserveSig] int put_TreeScope(int scope);
  void get_TreeFilter();
  [PreserveSig] int put_TreeFilter(IUiaCond cond);
}
[ComImport, Guid("14314595-b4bc-4055-95f2-58f2e42c9855"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaArr {
  [PreserveSig] int get_Length(out int n);
  [PreserveSig] int GetElement(int index, out IUiaEl el);
}
[ComImport, Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaEl {
  [PreserveSig] int SetFocus();
  void GetRuntimeId(); void FindFirst(); void FindAll(); void FindFirstBuildCache(); void FindAllBuildCache();
  [PreserveSig] int BuildUpdatedCache(IUiaCache req, out IUiaEl updated);
  [PreserveSig] int GetCurrentPropertyValue(int id, out object v);
  void GetCurrentPropertyValueEx();
  [PreserveSig] int GetCachedPropertyValue(int id, out object v);
  void GetCachedPropertyValueEx(); void GetCurrentPatternAs(); void GetCachedPatternAs();
  [PreserveSig] int GetCurrentPattern(int id, [MarshalAs(UnmanagedType.IUnknown)] out object p);
  void GetCachedPattern(); void GetCachedParent();
  [PreserveSig] int GetCachedChildren(out IUiaArr children);
}
[ComImport, Guid("4042c624-389c-4afc-a630-9df854a541fc"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaWalker {
  [PreserveSig] int GetParentElement(IUiaEl el, out IUiaEl parent);
  [PreserveSig] int GetFirstChildElement(IUiaEl el, out IUiaEl child);
  void GetLastChildElement();
  [PreserveSig] int GetNextSiblingElement(IUiaEl el, out IUiaEl next);
}
[ComImport, Guid("fb377fbe-8ea6-46d5-9c73-6499642d3059"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaInvoke { [PreserveSig] int Invoke(); }
[ComImport, Guid("a94cd8b1-0844-4cd6-9d2d-640537ab39e9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaValue { [PreserveSig] int SetValue([MarshalAs(UnmanagedType.BStr)] string v); }
[ComImport, Guid("94cf8058-9b8d-4ab9-8bfd-4cd0a33c8c70"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaToggle { [PreserveSig] int Toggle(); }
[ComImport, Guid("619be086-1f4e-4ee4-bafa-210128738730"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaExpand { [PreserveSig] int Expand(); [PreserveSig] int Collapse(); }
[ComImport, Guid("a8efa66a-0fda-421a-9194-38021f3578ea"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaSelItem { [PreserveSig] int Select(); }
[ComImport, Guid("b488300f-d015-4f19-9c29-bb595e3645ef"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaScrollItem { [PreserveSig] int ScrollIntoView(); }
[ComImport, Guid("88f4d42a-e881-459d-a77c-73bbbb7e02dc"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaScroll {
  [PreserveSig] int Scroll(int horizontal, int vertical);
  [PreserveSig] int SetScrollPercent(double horizontal, double vertical);
}
[ComImport, Guid("32eba289-3583-42c9-9c59-3b6d9a1e9b6a"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaText { void RangeFromPoint(); void RangeFromChild(); void GetSelection(); void GetVisibleRanges(); [PreserveSig] int get_DocumentRange(out IUiaRange r); }
[ComImport, Guid("a543cc6a-f4ae-494b-8239-c814481187a8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUiaRange {
  void Clone(); void Compare(); void CompareEndpoints(); void ExpandToEnclosingUnit(); void FindAttribute(); void FindText(); void GetAttributeValue(); void GetBoundingRectangles(); void GetEnclosingElement();
  [PreserveSig] int GetText(int max, [MarshalAs(UnmanagedType.BStr)] out string text);
}

public class UiaInfo {
  public int @ref, parent, level, more;
  public string controlType, name, automationId, className, toggle, expand, value;
  public bool enabled, offscreen, password, focused, settable, hasSelected, selected, invokable, scrollV, scrollH;
  public int x, y, w, h, pid; public long hwnd;
}
public class UiaState {
  public string type, name, automationId, toggle, expand, value;
  public bool enabled, password, gone, hasSelected, selected;
}

// PowerShell 会把 COM 对象包成 __ComObject、再传回 C# 时转不成接口：元素一律留在这里，PowerShell 只拿编号与普通数据。
public static class RcUia {
  static IUia uia;
  static IUia U() {
    if (uia == null) {
      // CUIAutomation8（Win8+）跨进程超时更稳，没有就退回 CUIAutomation
      try { uia = (IUia)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("e22ad333-b25f-460c-83d0-0581107395c9"))); }
      catch { uia = (IUia)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("ff48dba4-60ef-4201-aa87-54103eef594e"))); }
    }
    return uia;
  }
  static IUiaWalker walker;
  static IUiaWalker W() { if (walker == null) U().get_ControlViewWalker(out walker); return walker; }
  static IUiaEl FromHandle(IntPtr h) { IUiaEl e; return U().ElementFromHandle(h, out e) == 0 ? e : null; }
  static IUiaEl FromPoint(int x, int y) { var p = new RcDesk.POINT(); p.X = x; p.Y = y; IUiaEl e; return U().ElementFromPoint(p, out e) == 0 ? e : null; }
  static IUiaEl Focused() { IUiaEl e; try { return U().GetFocusedElement(out e) == 0 ? e : null; } catch { return null; } }
  static IUiaEl FirstChild(IUiaEl e) { IUiaEl c; try { return W().GetFirstChildElement(e, out c) == 0 ? c : null; } catch { return null; } }
  static IUiaEl Next(IUiaEl e) { IUiaEl n; try { return W().GetNextSiblingElement(e, out n) == 0 ? n : null; } catch { return null; } }

  static object P(IUiaEl e, int id) { object v = null; try { if (e.GetCurrentPropertyValue(id, out v) != 0) return null; } catch { return null; } return v; }
  static string S(IUiaEl e, int id) { var v = P(e, id); return v as string ?? (v == null ? "" : v.ToString()); }
  static bool B(IUiaEl e, int id) { var v = P(e, id); return v is bool && (bool)v; }
  static int I(IUiaEl e, int id, int dflt) { var v = P(e, id); return v is int ? (int)v : dflt; }
  static readonly Dictionary<int, string> Types = new Dictionary<int, string> {
    {50000,"Button"},{50001,"Calendar"},{50002,"CheckBox"},{50003,"ComboBox"},{50004,"Edit"},{50005,"Hyperlink"},{50006,"Image"},
    {50007,"ListItem"},{50008,"List"},{50009,"Menu"},{50010,"MenuBar"},{50011,"MenuItem"},{50012,"ProgressBar"},{50013,"RadioButton"},
    {50014,"ScrollBar"},{50015,"Slider"},{50016,"Spinner"},{50017,"StatusBar"},{50018,"Tab"},{50019,"TabItem"},{50020,"Text"},
    {50021,"ToolBar"},{50022,"ToolTip"},{50023,"Tree"},{50024,"TreeItem"},{50025,"Custom"},{50026,"Group"},{50027,"Thumb"},
    {50028,"DataGrid"},{50029,"DataItem"},{50030,"Document"},{50031,"SplitButton"},{50032,"Window"},{50033,"Pane"},{50034,"Header"},
    {50035,"HeaderItem"},{50036,"Table"},{50037,"TitleBar"},{50038,"Separator"},{50039,"SemanticZoom"},{50040,"AppBar"}};
  static string TypeName(IUiaEl e) { int t = I(e, 30003, 0); string n; return Types.TryGetValue(t, out n) ? n : (t == 0 ? "Control" : "Control" + t); }
  static UiaInfo Info(IUiaEl e) {
    var i = new UiaInfo();
    i.controlType = TypeName(e); i.name = S(e, 30005); i.automationId = S(e, 30011); i.className = S(e, 30012);
    i.enabled = B(e, 30010); i.offscreen = B(e, 30022); i.password = B(e, 30019);
    i.hwnd = I(e, 30020, 0); i.pid = I(e, 30002, 0);
    var r = P(e, 30001) as double[];
    if (r != null && r.Length == 4 && !double.IsInfinity(r[0])) { i.x = (int)r[0]; i.y = (int)r[1]; i.w = (int)r[2]; i.h = (int)r[3]; }
    return i;
  }
  static int[] Rect(IUiaEl e) {
    if (e == null) return null;
    var r = P(e, 30001) as double[];
    if (r == null || r.Length != 4 || double.IsInfinity(r[0]) || r[2] < 1 || r[3] < 1) return null;
    return new int[] { (int)r[0], (int)r[1], (int)r[2], (int)r[3] };
  }
  static object Pat(IUiaEl e, int id) { object p = null; try { if (e.GetCurrentPattern(id, out p) != 0) return null; } catch { return null; } return p; }
  // 读控件的文字内容：Value 优先，没有再读 Text（富文本、文档）
  static string ReadValue(IUiaEl e) {
    if (B(e, 30043)) { var v = P(e, 30045); if (v is string) return (string)v; }
    if (B(e, 30040)) {
      var tp = Pat(e, 10014) as IUiaText;
      if (tp != null) { IUiaRange r; if (tp.get_DocumentRange(out r) == 0 && r != null) { string s; if (r.GetText(4000, out s) == 0) return s; } }
    }
    return null;
  }
  static readonly string[] ToggleNames = { "Off", "On", "Indeterminate" };
  static readonly string[] ExpandNames = { "Collapsed", "Expanded", "PartiallyExpanded", "LeafNode" };
  // 可观察状态；密码框只标记，绝不读值
  static UiaState State(IUiaEl e) {
    var s = new UiaState();
    if (e == null) { s.gone = true; return s; }
    try {
      object probe; if (e.GetCurrentPropertyValue(30003, out probe) != 0 || probe == null || (probe is int && (int)probe == 0)) { s.gone = true; return s; }
      s.type = TypeName(e); s.name = S(e, 30005); s.automationId = S(e, 30011); s.enabled = B(e, 30010); s.password = B(e, 30019);
      if (B(e, 30041)) { int t = I(e, 30086, -1); if (t >= 0 && t < 3) s.toggle = ToggleNames[t]; }
      if (B(e, 30028)) { int t = I(e, 30070, -1); if (t >= 0 && t < 4) s.expand = ExpandNames[t]; }
      if (B(e, 30036)) { s.hasSelected = true; s.selected = B(e, 30079); }
      if (!s.password) s.value = ReadValue(e);
    } catch { s.gone = true; }
    return s;
  }
  static void Act(IUiaEl e, string action, string value) {
    int hr = -1;
    switch (action) {
      case "focus": hr = e.SetFocus(); break;
      case "invoke": { var p = Pat(e, 10000) as IUiaInvoke; if (p == null) throw new Exception("element has no Invoke pattern; try act click with this ref"); hr = p.Invoke(); break; }
      case "set_value": { var p = Pat(e, 10002) as IUiaValue; if (p == null) throw new Exception("element has no Value pattern; click it with this ref, then type"); hr = p.SetValue(value ?? ""); break; }
      case "select": { var p = Pat(e, 10010) as IUiaSelItem; if (p == null) throw new Exception("element has no SelectionItem pattern"); hr = p.Select(); break; }
      case "toggle": { var p = Pat(e, 10015) as IUiaToggle; if (p == null) throw new Exception("element has no Toggle pattern"); hr = p.Toggle(); break; }
      case "expand": { var p = Pat(e, 10005) as IUiaExpand; if (p == null) throw new Exception("element has no ExpandCollapse pattern"); hr = p.Expand(); break; }
      case "collapse": { var p = Pat(e, 10005) as IUiaExpand; if (p == null) throw new Exception("element has no ExpandCollapse pattern"); hr = p.Collapse(); break; }
      case "scroll_into_view": { var p = Pat(e, 10017) as IUiaScrollItem; hr = p != null ? p.ScrollIntoView() : ScrollList(e); break; }
      default: throw new Exception("unknown UIA action: " + action);
    }
    if (hr != 0) throw new Exception("UIA " + action + " failed (0x" + hr.ToString("X8") + "); the element may be disabled or gone - run uia_tree again");
  }

  // —— uia_tree：按会话各记各的 ref 表 ——
  // ref 在一个会话里一路往上编、不回头重用：同一个编号永远指同一个元素，不会因为又读了一次树就指到别的控件上。
  // 每个会话留最近三次读到的元素，更早的算过期。
  class RefGen {
    public Dictionary<int, IUiaEl> els = new Dictionary<int, IUiaEl>();
    public Dictionary<int, string> fps = new Dictionary<int, string>();
    public Dictionary<int, long> windows = new Dictionary<int, long>();
  }
  class RefTable { public int next = 1; public List<RefGen> gens = new List<RefGen>(); public long used; }
  static Dictionary<string, RefTable> tables = new Dictionary<string, RefTable>();
  static long useSeq = 0;
  static RefTable Table(string fk) {
    fk = fk ?? "";
    RefTable t;
    if (!tables.TryGetValue(fk, out t)) {
      if (tables.Count >= 24) { string oldest = null; long m = long.MaxValue; foreach (var kv in tables) if (kv.Value.used < m) { m = kv.Value.used; oldest = kv.Key; } if (oldest != null) tables.Remove(oldest); }
      t = new RefTable(); tables[fk] = t;
    }
    t.used = ++useSeq; return t;
  }
  static object CP(IUiaEl e, int id) { object v = null; try { if (e.GetCachedPropertyValue(id, out v) != 0) return null; } catch { return null; } return v; }
  static string CS(IUiaEl e, int id) { return CP(e, id) as string ?? ""; }
  static bool CB(IUiaEl e, int id) { var v = CP(e, id); return v is bool && (bool)v; }
  static int CI(IUiaEl e, int id, int dflt) { var v = CP(e, id); return v is int ? (int)v : dflt; }
  static readonly int[] CacheProps = { 30001, 30002, 30003, 30005, 30008, 30010, 30011, 30012, 30019, 30020, 30022, 30028, 30031, 30034, 30036, 30041, 30043, 30045, 30046, 30057, 30058, 30070, 30079, 30086 };
  static IUiaCache treeReq;
  static IUiaCache TreeReq() {
    if (treeReq == null) {
      IUiaCache r; if (U().CreateCacheRequest(out r) != 0 || r == null) throw new Exception("UI Automation cache request is unavailable");
      foreach (int p in CacheProps) r.AddProperty(p);
      r.put_TreeScope(3);
      IUiaCond c; if (U().get_ControlViewCondition(out c) == 0 && c != null) r.put_TreeFilter(c);
      treeReq = r;
    }
    return treeReq;
  }
  static string TypeOf(int t) { string n; return Types.TryGetValue(t, out n) ? n : (t == 0 ? "Control" : "Control" + t); }
  static UiaInfo CInfo(IUiaEl e) {
    var i = new UiaInfo();
    i.controlType = TypeOf(CI(e, 30003, 0)); i.name = CS(e, 30005); i.automationId = CS(e, 30011); i.className = CS(e, 30012);
    i.enabled = CB(e, 30010); i.offscreen = CB(e, 30022); i.password = CB(e, 30019); i.focused = CB(e, 30008);
    i.hwnd = CI(e, 30020, 0); i.pid = CI(e, 30002, 0);
    var r = CP(e, 30001) as double[];
    if (r != null && r.Length == 4 && !double.IsInfinity(r[0]) && !double.IsNaN(r[0])) { i.x = (int)r[0]; i.y = (int)r[1]; i.w = (int)r[2]; i.h = (int)r[3]; }
    if (CB(e, 30041)) { int t = CI(e, 30086, -1); if (t >= 0 && t < 3) i.toggle = ToggleNames[t]; }
    if (CB(e, 30028)) { int t = CI(e, 30070, -1); if (t >= 0 && t < 4) i.expand = ExpandNames[t]; }
    if (CB(e, 30036)) { i.hasSelected = true; i.selected = CB(e, 30079); }
    if (CB(e, 30043)) {
      i.settable = !CB(e, 30046);
      // 密码框只标记，绝不读值
      if (!i.password) { var v = CP(e, 30045) as string; if (v != null) i.value = v.Length > 160 ? v.Substring(0, 160) : v; }
    }
    i.invokable = CB(e, 30031);
    if (CB(e, 30034)) { i.scrollH = CB(e, 30057); i.scrollV = CB(e, 30058); }
    return i;
  }
  const char FpSep = (char)1;
  public static bool LastTruncated, LastDepthCut;
  // 逐层取（广度优先）：条数有上限时每一层都能顾到，不会把名额全花在第一个分支上；parent 记着父节点，排版时再按父子关系排回一棵树
  public static UiaInfo[] Tree(string fk, IntPtr hwnd, int depth, int max, int anchor, bool append, bool preview) {
    var req = TreeReq();
    IUiaEl root;
    if (anchor > 0) {
      if (RefWindow(fk, anchor) != hwnd.ToInt64()) throw new Exception("REF_WINDOW");
      if (Ref(fk, anchor, true).BuildUpdatedCache(req, out root) != 0 || root == null) throw new Exception("STALE_REF_GONE");
    } else if (U().ElementFromHandleBuildCache(hwnd, req, out root) != 0 || root == null) throw new Exception("UI Automation cannot attach to this window");
    // 附属菜单与主窗口算同一次读树。动作摘要不能挤掉模型仍在用的 ref。
    var tab = preview ? new RefTable() : Table(fk);
    var gen = append && tab.gens.Count > 0 ? tab.gens[tab.gens.Count - 1] : new RefGen();
    var timer = System.Diagnostics.Stopwatch.StartNew();
    var nodes = new List<UiaInfo>(); var byRef = new Dictionary<int, UiaInfo>();
    var queue = new List<object[]>(); queue.Add(new object[] { root, 0, 0, true });
    int qi = 0; LastDepthCut = false;
    while (qi < queue.Count && nodes.Count < max) {
      if (RcDesk.Stopped()) throw new Exception("ESC_STOP");
      if (preview && timer.ElapsedMilliseconds > 280) break;
      var item = queue[qi++]; var el = (IUiaEl)item[0]; int parent = (int)item[1], level = (int)item[2]; bool hasKids = (bool)item[3];
      UiaInfo info; try { info = CInfo(el); } catch { continue; }
      int id = tab.next++;
      gen.windows[id] = hwnd.ToInt64();
      gen.els[id] = el; gen.fps[id] = info.controlType + FpSep + info.automationId + FpSep + info.name;
      info.@ref = id; info.parent = parent; info.level = level; nodes.Add(info); byRef[id] = info;
      if (level >= depth) { LastDepthCut = true; continue; }
      IUiaEl full = el;
      if (!hasKids) { IUiaEl u = null; try { if (el.BuildUpdatedCache(req, out u) != 0 || u == null) continue; } catch { continue; } full = u; }
      IUiaArr arr = null; try { full.GetCachedChildren(out arr); } catch {}
      if (arr == null) continue;
      int n = 0; try { arr.get_Length(out n); } catch {}
      for (int k = 0; k < n; k++) {
        if (queue.Count >= max * 2) { info.more += n - k; break; }
        IUiaEl c = null; try { if (arr.GetElement(k, out c) != 0) c = null; } catch { c = null; }
        if (c != null) queue.Add(new object[] { c, id, level + 1, false });
      }
    }
    // 排了队但名额用完没轮到的：记在各自父节点上（「还有 N 个子项没列出」）
    for (; qi < queue.Count; qi++) { UiaInfo p; if (byRef.TryGetValue((int)queue[qi][1], out p)) p.more++; }
    LastTruncated = false; foreach (var x in nodes) if (x.more > 0) { LastTruncated = true; break; }
    if (!append && !preview) { tab.gens.Add(gen); while (tab.gens.Count > 3) tab.gens.RemoveAt(0); }
    return nodes.ToArray();
  }
  // check：动手之前核对这个元素还在、还是当初那个控件（虚拟化列表会把同一个界面对象换给另一行数据用）
  static IUiaEl Ref(string fk, int id, bool check) {
    var t = Table(fk);
    for (int g = t.gens.Count - 1; g >= 0; g--) {
      IUiaEl e; if (!t.gens[g].els.TryGetValue(id, out e)) continue;
      if (check) {
        int ct = I(e, 30003, 0);
        if (ct == 0) throw new Exception("STALE_REF_GONE");
        string[] fp = t.gens[g].fps[id].Split(new char[] { FpSep }, 3);
        if (TypeOf(ct) != fp[0] || S(e, 30011) != fp[1]) throw new Exception("STALE_REF_CHANGED");
        if ((ct == 50007 || ct == 50024 || ct == 50029) && S(e, 30005) != fp[2]) throw new Exception("STALE_REF_CHANGED");
      }
      return e;
    }
    throw new Exception(id > 0 && id < t.next ? "STALE_REF_OLD" : "STALE_REF_UNKNOWN");
  }
  public static int[] RefRect(string fk, int id) { var r = Rect(Ref(fk, id, true)); if (r == null) throw new Exception("REF_NO_RECT"); return r; }
  public static string RefName(string fk, int id) { try { return S(Ref(fk, id, false), 30005); } catch { return ""; } }
  // 这个 ref 是在哪个顶层窗口里读到的
  public static long RefWindow(string fk, int id) {
    var t = Table(fk);
    for (int g = t.gens.Count - 1; g >= 0; g--) if (t.gens[g].els.ContainsKey(id)) return t.gens[g].windows[id];
    return 0;
  }
  public static bool FocusIsPassword() { var f = Focused(); return f != null && B(f, 30019); }
  static IUiaEl Parent(IUiaEl el) {
    IUiaEl p; try { return W().GetParentElement(el, out p) == 0 ? p : null; } catch { return null; }
  }
  static bool ContainsElement(IUiaEl parent, IUiaEl child, int depth) {
    for (int i = 0; i <= depth && child != null; i++, child = Parent(child)) {
      int same;
      if (U().CompareElements(parent, child, out same) == 0 && same != 0) return true;
      if (RcDesk.Stopped()) throw new Exception("ESC_STOP");
    }
    return false;
  }
  public static bool VisibleAt(string fk, int id, int x, int y, bool hitTest) {
    var el = Ref(fk, id, true);
    var r = Rect(el);
    if (r == null || B(el, 30022) || x < r[0] || y < r[1] || x >= r[0]+r[2] || y >= r[1]+r[3]) return false;
    if (!hitTest) {
      RcDesk.RECT bounds;
      return RcDesk.GetWindowRect(new IntPtr(RefWindow(fk, id)), out bounds) &&
        x >= bounds.Left && y >= bounds.Top && x < bounds.Right && y < bounds.Bottom;
    }
    var at = FromPoint(x, y);
    if (at == null) return false;
    // 图标或文字可能是按钮的子元素，列表子项也可能由所在行代收点击。
    if (ContainsElement(el, at, 10)) return true;
    int type = I(at, 30003, 0);
    // ToolStrip 的命中代理只报告菜单容器；限于该窗真实弹层内、矩形完全落在菜单中的菜单项。
    if (type == 50009 && I(el, 30003, 0) == 50011 && I(el, 30002, 0) == I(at, 30002, -1)) {
      var menu = Rect(at); var host = new IntPtr(RefWindow(fk, id)); var actual = RcDesk.RootAt(x, y);
      if (actual != host && RcDesk.PointerFits(actual, host) && menu != null &&
          r[0] >= menu[0] && r[1] >= menu[1] && r[0]+r[2] <= menu[0]+menu[2] && r[1]+r[3] <= menu[1]+menu[3]) return true;
    }
    if ((type == 50000 || type == 50007 || type == 50024 || type == 50029) && ContainsElement(at, el, 2)) return true;
    // WinForms 菜单经主窗和弹层代理暴露的 RuntimeId 可能不同，必须同时核对类型、名称和完整矩形。
    if (type == 50011 && type == I(el, 30003, 0) && S(el, 30005).Length > 0 && S(el, 30005) == S(at, 30005)) {
      var other = Rect(at);
      if (other != null && r[0] == other[0] && r[1] == other[1] && r[2] == other[2] && r[3] == other[3]) return true;
    }
    return false;
  }
  // 有些 WinForms 列表只有容器实现了 Scroll。按真实子项顺序定位，不通过选中来滚动。
  static int ScrollList(IUiaEl el) {
    var list = Parent(el);
    var scroll = list == null ? null : Pat(list, 10004) as IUiaScroll;
    if (scroll == null || !B(list, 30058) || I(el, 30003, 0) != 50007) throw new Exception("NO_SCROLL_ITEM");
    IUiaEl full; IUiaArr items; int count;
    if (list.BuildUpdatedCache(TreeReq(), out full) != 0 || full.GetCachedChildren(out items) != 0 ||
        items == null || items.get_Length(out count) != 0 || count > 3000) throw new Exception("NO_SCROLL_ITEM");
    int total = 0, index = -1;
    for (int i = 0; i < count; ++i) {
      if (RcDesk.Stopped()) throw new Exception("ESC_STOP");
      IUiaEl child; int same;
      if (items.GetElement(i, out child) != 0 || child == null || CI(child, 30003, 0) != 50007) continue;
      if (index < 0 && U().CompareElements(el, child, out same) == 0 && same != 0) index = total;
      ++total;
    }
    if (index < 0) throw new Exception("STALE_REF_GONE");
    return scroll.SetScrollPercent(-1, 100.0 * index / Math.Max(1, total - 1));
  }
  static double ScrollOffset(IUiaEl container, int percentId, int start, int size, int center) {
    if (size <= 0 || (center >= start && center < start + size)) return -1;
    object pos = P(container, percentId), view = P(container, percentId + 1);
    if (!(pos is double) || !(view is double) || (double)pos < 0 || (double)view <= 0 || (double)view >= 100) return -1;
    double travel = size * (100 - (double)view) / (double)view;
    double desired = (double)pos + (center - start - size / 2.0) * 100 / travel;
    return Math.Max(0, Math.Min(100, desired));
  }
  public static void ActRef(string fk, int id, string action, string value) {
    var el = Ref(fk, id, true);
    Act(el, action, value);
    if (action != "scroll_into_view") return;
    // 内层滚到可见仍可能被外层裁掉。按每层实际视口滚动，不向前台盲发滚轮。
    var parent = Parent(el);
    for (int i = 0; i < 8 && parent != null; ++i, parent = Parent(parent)) {
      if (RcDesk.Stopped()) throw new Exception("ESC_STOP");
      var r = Rect(el);
      var viewport = Rect(parent);
      if (r != null && viewport != null && B(parent, 30034)) {
        double x = ScrollOffset(parent, 30053, viewport[0], viewport[2], r[0]+r[2]/2);
        double y = ScrollOffset(parent, 30055, viewport[1], viewport[3], r[1]+r[3]/2);
        if (x >= 0 || y >= 0) {
          var container = Pat(parent, 10004) as IUiaScroll;
          if (container != null) container.SetScrollPercent(x, y);
        }
      }
      if (r != null && VisibleAt(fk, id, r[0]+r[2]/2, r[1]+r[3]/2, false)) continue;
      var scroll = Pat(parent, 10017) as IUiaScrollItem;
      if (scroll != null) scroll.ScrollIntoView();
    }
  }
  // 后台点一个元素：先走控件自己的「默认动作」（不需要窗口在前台、也不需要没被挡住）；都不支持回 null，上层改投鼠标消息
  public static string DefaultAct(string fk, int id) {
    var e = Ref(fk, id, true);
    var inv = Pat(e, 10000) as IUiaInvoke; if (inv != null && inv.Invoke() == 0) return "invoke";
    var tg = Pat(e, 10015) as IUiaToggle; if (tg != null && tg.Toggle() == 0) return "toggle";
    var si = Pat(e, 10010) as IUiaSelItem; if (si != null && si.Select() == 0) return "select";
    var ex = Pat(e, 10005) as IUiaExpand;
    if (ex != null) { int st = I(e, 30070, -1); if (st == 0 || st == 1 || st == 2) { if ((st == 0 ? ex.Expand() : ex.Collapse()) == 0) return st == 0 ? "expand" : "collapse"; } }
    return null;
  }

  // —— 命中测试与结果确认要盯的控件 ——
  static IUiaEl hit, watch;
  public static UiaInfo HitAt(int x, int y) { hit = null; try { hit = FromPoint(x, y); } catch { } return hit == null ? null : Info(hit); }
  public static void WatchHit() { watch = hit; }
  public static void WatchRef(string fk, int id) { watch = Ref(fk, id, false); }
  public static void WatchNone() { watch = null; }
  public static void WatchHandle(IntPtr h) { watch = null; try { watch = FromHandle(h); } catch { } }
  public static bool HasWatch() { return watch != null; }
  public static UiaState WatchState() { return State(watch); }
  public static int[] WatchRect() { return Rect(watch); }
  public static UiaState FocusState() { var f = Focused(); return f == null ? null : State(f); }
  public static int[] FocusRect() { return Rect(Focused()); }

  // 前台窗口控件树里按名字（或非密码输入框的内容）找一段文字——预期里的 text
  public static string FindText(IntPtr hwnd, string q, int maxNodes, int maxMs) {
    var root = FromHandle(hwnd); if (root == null) return null;
    q = q.ToLowerInvariant();
    var sw = System.Diagnostics.Stopwatch.StartNew();
    var queue = new Queue<IUiaEl>(); queue.Enqueue(root); int n = 0;
    while (queue.Count > 0 && n < maxNodes && sw.ElapsedMilliseconds < maxMs) {
      var e = queue.Dequeue(); n++;
      string nm = S(e, 30005);
      if (nm.Length > 0 && nm.ToLowerInvariant().Contains(q)) return nm;
      if (B(e, 30043) && !B(e, 30019)) { var v = P(e, 30045) as string; if (v != null && v.ToLowerInvariant().Contains(q)) return v.Length > 120 ? v.Substring(0, 120) : v; }
      var c = FirstChild(e); while (c != null) { queue.Enqueue(c); c = Next(c); }
    }
    return null;
  }
}
'@
[RcDesk]::Dpi()
function Get-Bounds($display, $window) {
  if ($null -ne $window -and [long]$window -ne 0) {
    $r = New-Object RcDesk+RECT
    if ([RcDesk]::GetWindowRect([IntPtr][long]$window, [ref]$r)) { return New-Object System.Drawing.Rectangle $r.Left, $r.Top, ($r.Right - $r.Left), ($r.Bottom - $r.Top) }
    throw 'window not found (closed?)'
  }
  if ($display -eq -1) { return [System.Windows.Forms.SystemInformation]::VirtualScreen }
  $s = [System.Windows.Forms.Screen]::AllScreens
  if ($null -ne $display -and $display -ge 0 -and $display -lt $s.Length) { return $s[$display].Bounds }
  return [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
}
function Do-Displays {
  $arr = @(); $s = [System.Windows.Forms.Screen]::AllScreens
  for ($i = 0; $i -lt $s.Length; $i++) { $b = $s[$i].Bounds; $arr += @{ index = $i; primary = $s[$i].Primary; x = $b.X; y = $b.Y; w = $b.Width; h = $b.Height } }
  return ,$arr
}
function Capture-Raw($b, $window) {
  if ($null -ne $window -and [long]$window -ne 0 -and [RcDesk]::IsIconic([IntPtr][long]$window)) { throw 'WINDOW_MINIMIZED' }
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  # 指定了窗口：先让窗口自己画进位图（PrintWindow + PW_RENDERFULLCONTENT=2），盖在上面的别的窗口不会混进来；
  # 画不出来（老式/受保护窗口返回 false、或整张是黑的）再退回按屏幕区域截。
  $printed = $false
  if ($null -ne $window -and [long]$window -ne 0 -and -not [RcDesk]::IsIconic([IntPtr][long]$window)) {
    $hdc = $g.GetHdc()
    try { $printed = [RcDesk]::PrintWindow([IntPtr][long]$window, $hdc, 2) } finally { $g.ReleaseHdc($hdc) }
    if ($printed) {
      $lit = $false
      foreach ($f in 0.25, 0.5, 0.75) { foreach ($k in 0.25, 0.5, 0.75) { $px = $bmp.GetPixel([int](($b.Width - 1) * $f), [int](($b.Height - 1) * $k)); if (($px.R + $px.G + $px.B) -gt 0) { $lit = $true } } }
      if (-not $lit) { $printed = $false }
    }
  }
  if (-not $printed) { $g.CopyFromScreen($b.X, $b.Y, 0, 0, $bmp.Size) }
  $g.Dispose()
  return $bmp
}
# 截图/放大共用：在物理区域 $src（相对 $b 左上角）上取图，缩到预算尺寸，按需叠网格，存 JPEG。
function Render-Shot($raw, $sx, $sy, $sw, $sh, $grid, $scale) {
  # scale＝显示缩放（1.5＝150%）：先按它折成逻辑像素，再套图片预算
  $bw = $sw; $bh = $sh
  if ($null -ne $scale -and [double]$scale -gt 1.01) { $bw = [Math]::Max(1, [int][Math]::Round($sw / [double]$scale)); $bh = [Math]::Max(1, [int][Math]::Round($sh / [double]$scale)) }
  $fit = [RcDesk]::Fit($bw, $bh, 28, [int]$script:maxPx, [int]$script:maxTok)
  $tw = $fit[0]; $th = $fit[1]
  $out = New-Object System.Drawing.Bitmap $tw, $th
  $g = [System.Drawing.Graphics]::FromImage($out)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.DrawImage($raw, (New-Object System.Drawing.Rectangle 0, 0, $tw, $th), (New-Object System.Drawing.Rectangle $sx, $sy, $sw, $sh), [System.Drawing.GraphicsUnit]::Pixel)
  if ($grid) {
    # 网格按「图片像素」标注（=点击要传的坐标），每 100 一条细线、每 500 一条粗线
    $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(130, 255, 40, 40)), 1
    $pen5 = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(210, 255, 40, 40)), 2
    $font = New-Object System.Drawing.Font 'Consolas', 9
    $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(235, 255, 40, 40))
    for ($x = 100; $x -lt $tw; $x += 100) { $p = $pen; if ($x % 500 -eq 0) { $p = $pen5 }; $g.DrawLine($p, $x, 0, $x, $th); $g.DrawString([string]$x, $font, $brush, ($x + 2), 1) }
    for ($y = 100; $y -lt $th; $y += 100) { $p = $pen; if ($y % 500 -eq 0) { $p = $pen5 }; $g.DrawLine($p, 0, $y, $tw, $y); $g.DrawString([string]$y, $font, $brush, 1, ($y + 1)) }
  }
  $g.Dispose()
  $file = Join-Path $env:TEMP ('rcshot-' + [guid]::NewGuid().ToString('N') + '.jpg')
  $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  $ep = New-Object System.Drawing.Imaging.EncoderParameters 1
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([int64]75)
  $out.Save($file, $enc, $ep)
  $out.Dispose()
  return @{ file = $file; fw = $tw; fh = $th }
}
# 实时事件：桌面壳的覆盖层据此画 Claude 的指针、点击涟漪、输入气泡等。只在调用方要（fx）时发，与命令回包同一条 stdout、不带 id
function Emit($o) { if ($script:fx) { $o.evt = $o.type; [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 4)) } }
function Caret-Or-Focus {
  $c = [RcDesk]::Caret(); if ($c.Length -eq 4) { return @{ x = $c[0] + 3; y = $c[1] + 3; w = [Math]::Max(1, $c[2] - 6); h = [Math]::Max(1, $c[3] - 6) } }
  if (Fg-Ok) { try { $f = [RcUia]::FocusRect(); if ($null -ne $f) { return @{ x = $f[0]; y = $f[1]; w = $f[2]; h = $f[3] } } } catch {} }
  return $null
}
function Do-Shot($display, $grid, $window, $native, $popups) {
  $b = Get-Bounds $display $window
  if ($b.Width -lt 1 -or $b.Height -lt 1) { throw 'window/display has no capturable bounds' }
  Emit @{ type = 'shot'; rect = @{ x = $b.X; y = $b.Y; w = $b.Width; h = $b.Height } }
  $scale = 1.0
  if (-not $native) {
    $wh = [IntPtr]::Zero; if ($null -ne $window -and [long]$window -ne 0) { $wh = [IntPtr][long]$window }
    $scale = [RcDesk]::DpiAt($wh, $b.X, $b.Y, $b.Width, $b.Height) / 96.0
  }
  $raw = Capture-Raw $b $window
  try { $r = Render-Shot $raw 0 0 $b.Width $b.Height $grid $scale } finally { $raw.Dispose() }
  $res = @{ ok = $true; file = $r.file; w = $b.Width; h = $b.Height; ox = $b.X; oy = $b.Y; fw = $r.fw; fh = $r.fh; scale = $scale }
  # 按窗口截图时，它开着的菜单 / 下拉 / 名下对话框是另外的顶层窗口，主图里没有：各截一张小图一并交回
  if ($popups -and $null -ne $window -and [long]$window -ne 0) {
    $regs = New-Object System.Collections.ArrayList; $n = 0
    foreach ($pp in [RcDesk]::Popups([IntPtr][long]$window, 4)) {
      try {
        $pb = New-Object System.Drawing.Rectangle $pp.x, $pp.y, $pp.w, $pp.h
        $praw = Capture-Raw $pb $pp.hwnd
        try { $pr = Render-Shot $praw 0 0 $pp.w $pp.h $false $scale } finally { $praw.Dispose() }
        $n++
        [void]$regs.Add(@{ id = ('p' + $n); hwnd = $pp.hwnd; title = $pp.title; className = $pp.cls; owned = $pp.owned; file = $pr.file; w = $pp.w; h = $pp.h; ox = $pp.x; oy = $pp.y; fw = $pr.fw; fh = $pr.fh })
      } catch {}
    }
    $res.regions = @($regs)
  }
  return $res
}
# 放大：区域给的是物理偏移（相对帧左上角）；帧是窗口时按窗口当前位置取
function Do-Zoom($display, $window, $ox, $oy, $rx, $ry, $rw, $rh) {
  if ($null -ne $window -and [long]$window -ne 0) { $b = Get-Bounds $null $window } else { $b = New-Object System.Drawing.Rectangle ([int]$ox), ([int]$oy), ([int]$rx + [int]$rw), ([int]$ry + [int]$rh) }
  $raw = Capture-Raw $b $window
  try {
    $sx = [Math]::Max(0, [Math]::Min([int]$rx, $raw.Width - 1)); $sy = [Math]::Max(0, [Math]::Min([int]$ry, $raw.Height - 1))
    $sw = [Math]::Max(1, [Math]::Min([int]$rw, $raw.Width - $sx)); $sh = [Math]::Max(1, [Math]::Min([int]$rh, $raw.Height - $sy))
    $r = Render-Shot $raw $sx $sy $sw $sh $false 1.0
  } finally { $raw.Dispose() }
  Emit @{ type = 'shot'; rect = @{ x = $b.X + $sx; y = $b.Y + $sy; w = $sw; h = $sh } }
  return @{ ok = $true; file = $r.file; fw = $r.fw; fh = $r.fh }
}
function Window-Info($h) {
  if ($null -eq $h -or [long]$h -eq 0) { return $null }
  $titleBuf = New-Object System.Text.StringBuilder 1024; [void][RcDesk]::GetWindowText($h, $titleBuf, $titleBuf.Capacity)
  $classBuf = New-Object System.Text.StringBuilder 256; [void][RcDesk]::GetClassName($h, $classBuf, $classBuf.Capacity)
  [uint32]$procId = 0; [void][RcDesk]::GetWindowThreadProcessId($h, [ref]$procId)
  $r = New-Object RcDesk+RECT; [void][RcDesk]::GetWindowRect($h, [ref]$r)
  $procName = ''; $procPath = ''; try { $pr = Get-Process -Id $procId -ErrorAction Stop; $procName = $pr.ProcessName; try { $procPath = $pr.Path } catch {} } catch {}
  $st = 'normal'; if ([RcDesk]::IsIconic($h)) { $st = 'minimized' } elseif ([RcDesk]::IsZoomed($h)) { $st = 'maximized' }
  return @{ hwnd = [long]$h; title = $titleBuf.ToString(); className = $classBuf.ToString(); pid = [int]$procId; process = $procName; path = $procPath; x = $r.Left; y = $r.Top; w = ($r.Right - $r.Left); h = ($r.Bottom - $r.Top); state = $st }
}
# 落点命中测试：顶层窗口 + （窗口没挂死时）UIA 控件
function Hit-Info($ax, $ay) {
  $root = [RcDesk]::RootAt([int]$ax, [int]$ay)
  $w = Window-Info $root
  $ctl = $null
  [RcUia]::WatchNone()
  if ($root -ne [IntPtr]::Zero -and -not [RcDesk]::IsHungAppWindow($root)) {
    try {
      $i = [RcUia]::HitAt([int]$ax, [int]$ay)
      if ($null -ne $i) { $ctl = @{ type = $i.controlType; name = $i.name; automationId = $i.automationId } }
    } catch {}
  }
  return @{ window = $w; control = $ctl }
}
# —— 结果确认：动作前拍一份「现场」，动作后等界面稳定再拍一份，比出发生了什么 ——
function Thumb-Size($w, $h, $max) {
  if ($w -ge $h) { $sw = $max; $sh = [Math]::Max(4, [int][Math]::Round($max * $h / [Math]::Max(1, $w))) }
  else { $sh = $max; $sw = [Math]::Max(4, [int][Math]::Round($max * $w / [Math]::Max(1, $h))) }
  return ,@($sw, $sh)
}
function Take-Sigs($reg, $loc) {
  $g = $null; $l = $null; $gs = $null; $ls = $null
  if ($null -ne $reg) { $gs = Thumb-Size $reg.w $reg.h 128 }
  if ($null -ne $loc) { $ls = Thumb-Size $loc.w $loc.h 64 }
  # 后台操作：目标窗口可能被别的窗口挡着，按屏幕区域比只会比到挡在上面的东西——让窗口自己画一遍来比
  if ($null -ne $script:sigWin -and $null -ne $reg) {
    $lx = 0; $ly = 0; $lw = 0; $lh = 0; $la = 0; $lb = 0
    if ($null -ne $loc) { $lx = [int]$loc.x - [int]$reg.x; $ly = [int]$loc.y - [int]$reg.y; $lw = [int]$loc.w; $lh = [int]$loc.h; $la = $ls[0]; $lb = $ls[1] }
    $pair = [RcDesk]::SigWin($script:sigWin, $lx, $ly, $lw, $lh, $gs[0], $gs[1], $la, $lb)
    if ($null -ne $pair) { return @{ g = $pair[0]; l = $pair[1]; gs = $gs; ls = $ls } }
  }
  if ($null -ne $reg) { $g = [RcDesk]::Sig([int]$reg.x, [int]$reg.y, [int]$reg.w, [int]$reg.h, $gs[0], $gs[1]) }
  if ($null -ne $loc) { $l = [RcDesk]::Sig([int]$loc.x, [int]$loc.y, [int]$loc.w, [int]$loc.h, $ls[0], $ls[1]) }
  return @{ g = $g; l = $l; gs = $gs; ls = $ls }
}
# 两份指纹比出变化格数（整窗口, 局部）；masks＝要跳过的屏幕矩形（输入光标）
function Diff-Sigs($p, $a, $b, $masks) {
  $dg = 0; $dl = 0
  if ($null -ne $a.g) { $dg = [RcDesk]::DiffMasked($a.g, $b.g, 16, [int]$p.reg.x, [int]$p.reg.y, [int]$p.reg.w, [int]$p.reg.h, $a.gs[0], $a.gs[1], $masks) }
  if ($null -ne $a.l) { $dl = [RcDesk]::DiffMasked($a.l, $b.l, 24, [int]$p.loc.x, [int]$p.loc.y, [int]$p.loc.w, [int]$p.loc.h, $a.ls[0], $a.ls[1], $masks) }
  return ,@($dg, $dl)
}
function Rect-Of($hwnd) {
  if ($null -eq $hwnd -or $hwnd -eq [IntPtr]::Zero) { return $null }
  $r = New-Object RcDesk+RECT
  if (-not [RcDesk]::GetWindowRect($hwnd, [ref]$r)) { return $null }
  $rw = $r.Right - $r.Left; $rh = $r.Bottom - $r.Top
  if ($rw -lt 2 -or $rh -lt 2) { return $null }
  return @{ x = $r.Left; y = $r.Top; w = $rw; h = $rh }
}
function Rect-Hash($b) {
  if ($null -eq $b -or $b[2] -lt 3 -or $b[3] -lt 3) { return $null }
  return @{ x = $b[0]; y = $b[1]; w = [Math]::Min(800, $b[2]); h = [Math]::Min(400, $b[3]) }
}
function Fg-Ok { $fg = [RcDesk]::GetForegroundWindow(); return ($fg -ne [IntPtr]::Zero -and -not [RcDesk]::IsHungAppWindow($fg)) }
# 控件状态（C# 里读，密码框只标记、绝不读值）转成 hashtable 交给 JSON
function State-Hash($s) {
  if ($null -eq $s) { return $null }
  if ($s.gone) { return @{ gone = $true } }
  $h = @{ type = $s.type; name = $s.name; automationId = $s.automationId; enabled = $s.enabled; password = $s.password }
  if ($null -ne $s.toggle) { $h.toggle = $s.toggle }
  if ($null -ne $s.expand) { $h.expand = $s.expand }
  if ($s.hasSelected) { $h.selected = $s.selected }
  if ($null -ne $s.value) { $h.value = $s.value }
  return $h
}
function Focus-State { if (-not (Fg-Ok)) { return $null }; try { return State-Hash ([RcUia]::FocusState()) } catch { return $null } }
function Watch-State { if (-not [RcUia]::HasWatch()) { return $null }; try { return State-Hash ([RcUia]::WatchState()) } catch { return @{ gone = $true } } }
# 鼠标刚移过来时悬停高亮还在淡入：等落点附近静下来再拍「动作前」，免得把悬停效果算成点击的结果
function Settle-Local($ax, $ay, $maxMs) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew(); $prev = $null
  while ($sw.ElapsedMilliseconds -lt $maxMs) {
    Start-Sleep -Milliseconds 40
    $cur = [RcDesk]::Sig([int]$ax - 64, [int]$ay - 64, 128, 128, 32, 32)
    if ($null -ne $prev -and [RcDesk]::DiffCells($prev, $cur, 10) -eq 0) { return }
    $prev = $cur
  }
}
# 动作前：比对区域＝落点所在的顶层窗口（没有落点就用前台窗口），局部区域＝落点周围 256 像素 / 目标控件 / 焦点控件
function Obs-Pre($ax, $ay, $bg) {
  $fg = [RcDesk]::GetForegroundWindow()
  $regWin = $fg
  $script:sigWin = $null
  # bg＝后台操作的目标窗口：比对范围就是它，指纹取它自己画的内容
  if ($null -ne $bg -and $bg -ne [IntPtr]::Zero) { $regWin = $bg; $script:sigWin = $bg }
  elseif ($null -ne $ax) { $root = [RcDesk]::RootAt([int]$ax, [int]$ay); if ($root -ne [IntPtr]::Zero) { $regWin = $root } }
  $reg = Rect-Of $regWin
  if ($null -eq $reg) { $sb = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $reg = @{ x = $sb.X; y = $sb.Y; w = $sb.Width; h = $sb.Height } }
  $loc = $null
  if ($null -ne $ax) { $loc = @{ x = [int]$ax - 128; y = [int]$ay - 128; w = 256; h = 256 } }
  elseif ([RcUia]::HasWatch()) { $loc = Rect-Hash ([RcUia]::WatchRect()) }
  elseif (Fg-Ok) { $loc = Rect-Hash ([RcUia]::FocusRect()) }
  $key = [RcDesk]::TopKey()
  $titles = @{}; foreach ($k in $key.Split(',')) { if ($k) { $titles[$k] = [RcDesk]::Title([IntPtr][long]$k) } }
  $script:pre = @{ reg = $reg; loc = $loc; sig = (Take-Sigs $reg $loc); caret = [RcDesk]::Caret(); fg = $fg; key = $key; titles = $titles; focusState = (Focus-State); hasEl = [RcUia]::HasWatch(); elState = (Watch-State) }
}
function Find-Text($q) {
  if (-not (Fg-Ok)) { return $null }
  try { return [RcUia]::FindText([RcDesk]::GetForegroundWindow(), [string]$q, 1500, 1200) } catch { return $null }
}
# window/gone 按标题、进程名、类名匹配（同 wait_for_window），命中项带上程序名；
# scope＝按键/打字的目标窗口（没给就是 0，全局匹配）
function Check-Expect($exp, $scope) {
  $checks = New-Object System.Collections.ArrayList; $all = $true
  $sc = [IntPtr]::Zero; if ($null -ne $scope -and [long]$scope -ne 0) { $sc = [IntPtr][long]$scope }
  if ($null -ne $exp.window) {
    # 给了目标窗口：先认它那个程序的窗口；别的程序的窗口只有这次新开的才算，动作前就在的同名窗口不能拿来冒充
    $hits = @([RcDesk]::FindWins([string]$exp.window, $sc))
    $pick = $null; $other = $false
    if ($script:pre.launch) {
      # ShellExecute 可能转交旧实例。只认新窗口或实际切到前台的实例，不认常驻覆盖层。
      $fg = [RcDesk]::GetForegroundWindow()
      foreach ($candidate in $hits) {
        $h = [IntPtr][long]$candidate.hwnd
        if (-not [RcDesk]::LaunchCandidate($h)) { continue }
        $fresh = -not $script:pre.titles.ContainsKey([string]$candidate.hwnd)
        if ($h -eq $fg -and ($fresh -or $fg -ne $script:pre.fg)) { $pick = $candidate; break }
        if ($fresh -and $null -eq $pick) { $pick = $candidate }
      }
    }
    elseif ($sc -eq [IntPtr]::Zero) { if ($hits.Count -gt 0) { $pick = $hits[0] } }
    else {
      $mine = @($hits | Where-Object { $_.same })
      if ($mine.Count -gt 0) { $pick = $mine[0] }
      else {
        $new = @($hits | Where-Object { $null -eq $script:pre -or -not $script:pre.titles.ContainsKey([string]$_.hwnd) })
        if ($new.Count -gt 0) { $pick = $new[0]; $other = $true }
      }
    }
    $ok = $null -ne $pick
    if (-not $ok) { $all = $false }
    $chk = @{ key = 'window'; want = [string]$exp.window; ok = $ok; got = '' }
    if ($ok) { $chk.got = [string]$pick.title; $chk.proc = [string]$pick.app; if ($other) { $chk.other = $true } }
    elseif ($hits.Count -gt 0) { $chk.got = [string]$hits[0].title; $chk.proc = [string]$hits[0].app; $chk.stale = $true; $chk.launch = [bool]$script:pre.launch }
    [void]$checks.Add($chk)
  }
  if ($null -ne $exp.gone) {
    # 给了目标窗口：只看它那个程序的窗口还在不在，别的程序恰好开着同名窗口不算没关掉
    $hits = @([RcDesk]::FindWins([string]$exp.gone, $sc))
    if ($sc -ne [IntPtr]::Zero) { $hits = @($hits | Where-Object { $_.same }) }
    $ok = $hits.Count -eq 0
    if (-not $ok) { $all = $false }
    $chk = @{ key = 'gone'; want = [string]$exp.gone; ok = $ok; got = '' }
    if (-not $ok) { $chk.got = [string]$hits[0].title; $chk.proc = [string]$hits[0].app }
    [void]$checks.Add($chk)
  }
  if ($null -ne $exp.focus -or $null -ne $exp.value) {
    $fs = Focus-State
    if ($null -ne $exp.focus) {
      $got = ''; if ($null -ne $fs) { $got = (([string]$fs.type) + ' ' + ([string]$fs.name) + ' ' + ([string]$fs.automationId)).Trim() }
      $ok = $got.ToLower().Contains(([string]$exp.focus).ToLower())
      if (-not $ok) { $all = $false }
      [void]$checks.Add(@{ key = 'focus'; want = [string]$exp.focus; ok = $ok; got = $got })
    }
    if ($null -ne $exp.value) {
      $want = ([string]$exp.value).Replace([string][char]13, '')
      $got = $null; if ($null -ne $fs -and -not $fs.password -and $null -ne $fs.value) { $got = ([string]$fs.value).Replace([string][char]13, '') }
      $ok = ($null -ne $got) -and $got.Contains($want)
      if (-not $ok) { $all = $false }
      $show = ''; if ($null -ne $got) { $show = $got.Substring(0, [Math]::Min(120, $got.Length)) }
      [void]$checks.Add(@{ key = 'value'; want = [string]$exp.value; ok = $ok; got = $show; unreadable = ($null -eq $got) })
    }
  }
  if ($null -ne $exp.text) {
    $q = [string]$exp.text
    $f = Find-Text $q
    if ($null -eq $f) { $titles = @(); foreach ($k in ([RcDesk]::TopKey()).Split(',')) { if ($k) { $titles += [RcDesk]::Title([IntPtr][long]$k) } }; $t = @($titles | Where-Object { $_.ToLower().Contains($q.ToLower()) }); if ($t.Count -gt 0) { $f = [string]$t[0] } }
    $ok = $null -ne $f
    if (-not $ok) { $all = $false }
    [void]$checks.Add(@{ key = 'text'; want = $q; ok = $ok; got = [string]$f })
  }
  return @{ ok = $all; checks = @($checks) }
}
# 动作后：每 ~100ms 比一次画面。有变化 → 连续两次不再变才算稳定；一直没变化 → 等满 noChangeMs 收手；
# 给了 expect → 一直等到预期全部满足（且画面稳定）或超时。界面一直在动（动画/视频）就等满 maxMs。
function Obs-Post($o) {
  $p = $script:pre
  if ($null -eq $p) { return $null }
  $max = [Math]::Max(200, [Math]::Min(15000, [int]$o.maxMs))
  $noChange = [Math]::Max(150, [Math]::Min($max, [int]$o.noChangeMs))
  $exp = $o.expect
  $hasExp = $null -ne $exp
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  Start-Sleep -Milliseconds 100
  $last = $null; $lastCaret = $null; $quiet = 0; $ever = $false; $checks = $null; $expOk = $false; $nextExp = 0; $dg = 0; $dl = 0
  while ($true) {
    if ([RcDesk]::Stopped()) { $script:pre = $null; throw 'ESC_STOP' }
    $cur = Take-Sigs $p.reg $p.loc
    $caret = [RcDesk]::Caret()
    $d = Diff-Sigs $p $p.sig $cur ([RcDesk]::Join($p.caret, $caret))
    $dg = $d[0]; $dl = $d[1]
    if ($dg -gt 0 -or $dl -ge 2 -or ([RcDesk]::TopKey() -ne $p.key) -or ([RcDesk]::GetForegroundWindow() -ne $p.fg)) { $ever = $true }
    if ($null -ne $last) { $q = Diff-Sigs $p $last $cur ([RcDesk]::Join($lastCaret, $caret)); if ($q[0] -eq 0 -and $q[1] -eq 0) { $quiet++ } else { $quiet = 0 } }
    $last = $cur; $lastCaret = $caret
    $t = $sw.ElapsedMilliseconds
    if ($hasExp) {
      if ($t -ge $nextExp) { $r = Check-Expect $exp $o.target; $checks = $r.checks; $expOk = [bool]$r.ok; $nextExp = $t + 250 }
      if ($expOk -and $quiet -ge 1) { break }
    } elseif (($ever -and $quiet -ge 2) -or (-not $ever -and $quiet -ge 1 -and $t -ge $noChange)) { break }
    if ($t -ge $max) { break }
    Start-Sleep -Milliseconds 80
  }
  if ($hasExp -and -not $expOk) { $r = Check-Expect $exp $o.target; $checks = $r.checks; $expOk = [bool]$r.ok }
  $nowKey = [RcDesk]::TopKey()
  $now = @{}; foreach ($k in $nowKey.Split(',')) { if ($k) { $now[$k] = 1 } }
  $opened = New-Object System.Collections.ArrayList
  foreach ($k in $now.Keys) { if (-not $p.titles.ContainsKey($k) -and $opened.Count -lt 6) { $wi = Window-Info ([IntPtr][long]$k); if ($null -ne $wi) { [void]$opened.Add(@{ hwnd = $wi.hwnd; title = $wi.title; process = $wi.process }) } } }
  $closed = New-Object System.Collections.ArrayList
  foreach ($k in $p.titles.Keys) { if (-not $now.ContainsKey($k) -and $closed.Count -lt 6) { [void]$closed.Add([string]$p.titles[$k]) } }
  $fgNow = [RcDesk]::GetForegroundWindow()
  $res = @{
    settledMs = [int]$sw.ElapsedMilliseconds; stable = ($quiet -ge 1); pixels = ($dg -gt 0 -or $dl -ge 2); cells = $dg; localCells = $dl
    opened = @($opened); closed = @($closed); fgChanged = ($fgNow -ne $p.fg); foreground = (Window-Info $fgNow)
    focusBefore = $p.focusState; focusAfter = (Focus-State)
    hasControl = [bool]$p.hasEl; controlBefore = $p.elState; controlAfter = (Watch-State)
  }
  if ($hasExp) { $res.expect = @{ ok = $expOk; checks = @($checks) } }
  $script:pre = $null
  return $res
}
# 帧内物理偏移 -> 屏幕绝对坐标。帧是窗口：按窗口【当前】矩形换算，尺寸变了就拒绝。
# $pt＝要换算的那个点（{ref} 或 {fx,fy}）；省略就是指令自己。拖拽的终点、途经点和起点共用同一个帧
function Resolve-Point($c, $pt) {
  if ($null -eq $pt) { $pt = $c }
  if ($null -ne $pt.ref) {
    $bb = [RcUia]::RefRect([string]$c.fk, [int]$pt.ref)
    return @{ x = $bb[0] + ($bb[2] -shr 1); y = $bb[1] + ($bb[3] -shr 1) }
  }
  $ox = [int]$c.ox; $oy = [int]$c.oy
  if ($null -ne $c.win -and [long]$c.win -ne 0) {
    $h = [IntPtr][long]$c.win
    if (-not [RcDesk]::IsWindow($h)) { throw 'FRAME_GONE' }
    $r = New-Object RcDesk+RECT; [void][RcDesk]::GetWindowRect($h, [ref]$r)
    if ([Math]::Abs(($r.Right - $r.Left) - [int]$c.ew) -gt 2 -or [Math]::Abs(($r.Bottom - $r.Top) - [int]$c.eh) -gt 2) { throw 'FRAME_RESIZED' }
    $ox = $r.Left; $oy = $r.Top
  }
  return @{ x = $ox + [int]$pt.fx; y = $oy + [int]$pt.fy }
}
# 后台投递的目标顶层窗口：按窗口截的图＝那个窗口（被挡住也投给它）；按 ref＝读到它的那个窗口（落点处是同一个程序的弹出层就用弹出层）；
# 否则＝落点处最上面的窗口
function Bg-Target($c, $p) {
  if ($null -ne $c.win -and [long]$c.win -ne 0) { return [IntPtr][long]$c.win }
  $top = [RcDesk]::RootAt($p.x, $p.y)
  if ($null -ne $c.ref) {
    $rw = [IntPtr][long]([RcUia]::RefWindow([string]$c.fk, [int]$c.ref))
    if ($rw -eq [IntPtr]::Zero) { return $top }
    if ($top -ne [IntPtr]::Zero -and [RcDesk]::PointerFits($top, $rw)) { return $top }
    return $rw
  }
  return $top
}
function Far($a, $p) { return ([Math]::Abs($a.X - $p.x) + [Math]::Abs($a.Y - $p.y)) -gt 3 }
function Check-Point($c, $p, $target) {
  if ($target -eq [IntPtr]::Zero) { return }
  $actual = [RcDesk]::RootAt($p.x, $p.y)
  if (-not [RcDesk]::PointerFits($actual, $target)) { throw 'POINT_OUTSIDE' }
  if ($null -ne $c.ref -and -not [RcUia]::VisibleAt([string]$c.fk, [int]$c.ref, $p.x, $p.y, $true)) {
    $script:pre = $null
    return @{ ok = $false; code = 'REF_CLIPPED'; target = (Hit-Info $p.x $p.y) }
  }
}
function Do-Pointer($c) {
  $kind = [string]$c.kind
  $p = Resolve-Point $c $null
  # 拖拽：起点 → 途经点 → 终点（屏幕坐标）
  $pts = $null
  if ($kind -eq 'drag') {
    $pts = New-Object System.Collections.Generic.List[int]
    $pts.Add([int]$p.x); $pts.Add([int]$p.y)
    foreach ($w in @($c.path)) { if ($null -ne $w) { $q = Resolve-Point $c $w; $pts.Add([int]$q.x); $pts.Add([int]$q.y) } }
    $e = Resolve-Point $c $c.to; $pts.Add([int]$e.x); $pts.Add([int]$e.y)
  }
  $hit = Hit-Info $p.x $p.y
  # 真鼠标键盘送不进去（锁屏、安全桌面）：自动改走后台
  $locked = [RcDesk]::InputBlocked()
  $bg = ([string]$c.delivery -eq 'background') -or $locked
  $expected = [IntPtr][long]$c.win
  if ($null -ne $c.ref) { $expected = [IntPtr][long][RcUia]::RefWindow([string]$c.fk, [int]$c.ref) }
  if ([long]$c.requested -gt 0) {
    $requested = [IntPtr][long]$c.requested
    if ($expected -ne [IntPtr]::Zero -and -not [RcDesk]::PointerFits($expected, $requested)) { throw 'REF_WINDOW' }
    if ($expected -eq [IntPtr]::Zero) { $expected = $requested }
  }
  $obsOn = ($null -ne $c.obs) -and [bool]$c.obs.on -and ($kind -ne 'move')
  $how = 'input'; $T = [IntPtr]::Zero
  if (-not $bg) {
    if ($c.guard) {
      $root = $hit.window
      if ($null -ne $root -and $null -ne $c.banner -and [long]$c.banner -ne 0 -and [long]$root.hwnd -eq [long]$c.banner) { return @{ ok = $false; code = 'BANNER'; screen = $p; target = $hit } }
      # 顶部状态条整块（含透明边距）：它常驻最前、停止键就在里面
      $br = $c.bannerRect
      if ($null -ne $br -and @($br).Count -eq 4 -and $p.x -ge $br[0] -and $p.x -lt ($br[0] + $br[2]) -and $p.y -ge $br[1] -and $p.y -lt ($br[1] + $br[3])) { return @{ ok = $false; code = 'BANNER'; screen = $p; target = $hit } }
      if ($expected -ne [IntPtr]::Zero -and -not [RcDesk]::PointerFits([IntPtr][long]$root.hwnd, $expected)) { return @{ ok = $false; code = 'COVERED'; screen = $p; target = $hit } }
      $blocked = Check-Point $c $p $expected
      if ($blocked) { return $blocked }
    }
    $was = [System.Windows.Forms.Cursor]::Position
    if ($script:fx) {
      $ms = [RcDesk]::GlideMs($p.x, $p.y)
      $label = ''; if ($null -ne $hit.control) { $label = [string]$hit.control.name }
      Emit @{ type = 'move'; from = @{ x = $was.X; y = $was.Y }; to = @{ x = $p.x; y = $p.y }; ms = $ms; kind = $kind; button = [string]$c.button; target = $label }
      [RcDesk]::Glide($p.x, $p.y, $ms)
    } else { [void][RcDesk]::SetCursorPos($p.x, $p.y) }
    if ($obsOn) {
      if (([Math]::Abs($was.X - $p.x) + [Math]::Abs($was.Y - $p.y)) -gt 2) { Settle-Local $p.x $p.y 320 } else { Start-Sleep -Milliseconds 20 }
      [RcUia]::WatchHit(); Obs-Pre $p.x $p.y $null
    } else { Start-Sleep -Milliseconds 20 }
    if ($kind -ne 'move') {
      # 落点前最后核一次：真鼠标被人挪走了（用户正在用鼠标）就不点，免得点到别处
      if (Far ([System.Windows.Forms.Cursor]::Position) $p) {
        [void][RcDesk]::SetCursorPos($p.x, $p.y); Start-Sleep -Milliseconds 30
        if (Far ([System.Windows.Forms.Cursor]::Position) $p) { $script:pre = $null; throw 'CURSOR_MOVED' }
      }
      # 悬停期间可能出现菜单、浮层或滚动。按下前以实际光标位置再核一次。
      if ($c.guard) {
        $blocked = Check-Point $c ([System.Windows.Forms.Cursor]::Position) $expected
        if ($blocked) { return $blocked }
        if (Far ([System.Windows.Forms.Cursor]::Position) $p) { throw 'CURSOR_MOVED' }
      }
    }
    switch ($kind) {
      'click'  { Emit @{ type = 'click'; x = $p.x; y = $p.y; button = [string]$c.button; count = [int]$c.count }; [RcDesk]::Click([string]$c.button, [int]$c.count) }
      'scroll' {
        Emit @{ type = 'scroll'; x = $p.x; y = $p.y; amount = [int]$c.amount; amountX = [int]$c.amountX }
        if ([int]$c.amount -ne 0) { [RcDesk]::Wheel([int]$c.amount) }
        if ([int]$c.amountX -ne 0) { [RcDesk]::WheelH([int]$c.amountX) }
      }
      'drag'   {
        Emit @{ type = 'drag'; from = @{ x = $pts[0]; y = $pts[1] }; to = @{ x = $pts[$pts.Count - 2]; y = $pts[$pts.Count - 1] }; button = [string]$c.button }
        [RcDesk]::Drag($pts.ToArray(), [string]$c.button, 8)
      }
      default  { }
    }
  } else {
    $T = Bg-Target $c $p
    if ($expected -ne [IntPtr]::Zero -and -not [RcDesk]::PointerFits($T, $expected)) { throw 'POINT_OUTSIDE' }
    if ($T -eq [IntPtr]::Zero -or -not [RcDesk]::IsWindow($T)) { throw 'BG_NO_TARGET' }
    if ([RcDesk]::IsIconic($T)) { throw 'WINDOW_MINIMIZED' }
    # 落点处现在看得见的是不是它：看不见（被挡住）时屏幕上的命中信息说的是挡在上面的窗口，不能拿来报
    $seen = ([RcDesk]::RootAt($p.x, $p.y) -eq $T)
    if (-not $seen) { [RcUia]::WatchNone(); $hit = @{ window = (Window-Info $T); control = $null; covered = $true } }
    $child = [RcDesk]::DeepChild($T, $p.x, $p.y)
    $cp = [RcDesk]::ToClient($child, $p.x, $p.y)
    if ($script:fx) {
      $from = $script:vptr; if ($null -eq $from) { $from = @{ x = $p.x; y = $p.y } }
      $label = ''; if ($null -ne $hit.control) { $label = [string]$hit.control.name }
      Emit @{ type = 'move'; from = $from; to = @{ x = $p.x; y = $p.y }; ms = 120; kind = $kind; button = [string]$c.button; target = $label; virtual = $true }
      Start-Sleep -Milliseconds 120
    }
    $script:vptr = @{ x = $p.x; y = $p.y }
    if ($obsOn) {
      if ($null -ne $c.ref) { try { [RcUia]::WatchRef([string]$c.fk, [int]$c.ref) } catch { [RcUia]::WatchNone() } }
      elseif ($seen) { [RcUia]::WatchHit() }
      Obs-Pre $p.x $p.y $T
    }
    $how = 'message'
    switch ($kind) {
      'click'  {
        Emit @{ type = 'click'; x = $p.x; y = $p.y; button = [string]$c.button; count = [int]$c.count; virtual = $true }
        $done = $null
        # 按 ref 的普通单击：先走控件自己的默认动作（按钮、勾选框、列表项、展开收起），不支持再投鼠标消息
        if ($null -ne $c.ref -and [int]$c.count -eq 1 -and [string]$c.button -eq 'left') { $done = [RcUia]::DefaultAct([string]$c.fk, [int]$c.ref) }
        if ($null -ne $done) { $how = 'uia:' + $done } else { [RcDesk]::BgClick($child, $cp[0], $cp[1], [string]$c.button, [int]$c.count) }
      }
      'scroll' {
        Emit @{ type = 'scroll'; x = $p.x; y = $p.y; amount = [int]$c.amount; amountX = [int]$c.amountX; virtual = $true }
        [RcDesk]::BgWheel($child, $p.x, $p.y, [int]$c.amount, [int]$c.amountX)
      }
      'drag'   {
        Emit @{ type = 'drag'; from = @{ x = $pts[0]; y = $pts[1] }; to = @{ x = $pts[$pts.Count - 2]; y = $pts[$pts.Count - 1] }; button = [string]$c.button; virtual = $true }
        $cl = New-Object System.Collections.Generic.List[int]
        for ($i = 0; $i + 1 -lt $pts.Count; $i += 2) { $q = [RcDesk]::ToClient($child, $pts[$i], $pts[$i + 1]); $cl.Add($q[0]); $cl.Add($q[1]) }
        [RcDesk]::BgDrag($child, $cl.ToArray(), [string]$c.button, 8)
      }
      'move'   { [RcDesk]::BgMove($child, $cp[0], $cp[1]) }
      default  { }
    }
  }
  $obs = $null; if ($obsOn) { $obs = Obs-Post $c.obs }
  $res = @{ ok = $true; screen = $p; target = $hit; obs = $obs; how = $how }
  if ($bg) { $res.delivery = 'background'; if ($locked) { $res.locked = $true } }
  # 目标程序的权限比客户端高：系统会不声不响地丢掉发给它的输入，说明白免得白试
  $tp = 0; if ($null -ne $hit.window) { $tp = [int]$hit.window.pid }
  if ($tp -ne 0 -and [RcDesk]::Higher([uint32]$tp)) { $res.elevated = $true }
  return $res
}
function Do-Cursor { $q = [System.Windows.Forms.Cursor]::Position; return @{ ok = $true; absX = $q.X; absY = $q.Y } }
function Do-Windows {
  $arr = @(); foreach ($h in [RcDesk]::Windows()) {
    if ([RcDesk]::Ours($h)) { continue }
    $i = Window-Info $h
    if ($null -eq $i -or -not $i.title) { continue }
    if ($i.state -ne 'minimized' -and -not [RcDesk]::LaunchCandidate($h)) { $i.passive = $true }
    $arr += $i
  }
  return ,$arr
}
function Do-Active { return Window-Info ([RcDesk]::GetForegroundWindow()) }
function Do-Processes {
  $arr = @(); foreach ($p in (Get-Process | Sort-Object ProcessName, Id | Select-Object -First 500)) {
    $pp = ''; try { $pp = $p.Path } catch {}
    $arr += @{ pid = $p.Id; name = $p.ProcessName; title = $p.MainWindowTitle; path = $pp; cpu = $p.CPU; workingSet = [long]$p.WorkingSet64 }
  }; return ,$arr
}
# 启动程序/打开文件/网址：走 ShellExecute（同双击和「运行」框），参数串由 node 侧按 Windows 命令行规则拼好。
# 参数别叫 $args（PowerShell 的自动变量，传进来的值会被吞掉）；Start-Process -PassThru 碰到 URI/协议激活拿不到进程就直接报错，
# 这里拿不到进程算正常（activated）
function Do-Launch($file, $argline, $cwd, $obs) {
  if (-not $file) { throw 'launch 需要 file' }
  $on = Obs-On $obs
  if ($on) { [RcUia]::WatchNone(); Obs-Pre $null $null $null }
  if ($on) { $script:pre.launch = $true }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = [string]$file; $psi.UseShellExecute = $true
  if ($argline) { $psi.Arguments = [string]$argline }
  if ($cwd) { $psi.WorkingDirectory = [string]$cwd }
  $p = $null
  try { $p = [System.Diagnostics.Process]::Start($psi) }
  catch {
    $script:pre = $null
    $e = $_.Exception; while ($null -ne $e.InnerException) { $e = $e.InnerException }
    $where = 'file=' + [string]$file; if ($argline) { $where += '，参数=' + [string]$argline }; if ($cwd) { $where += '，cwd=' + [string]$cwd }
    throw ('启动失败：' + $e.Message + '（' + $where + '）')
  }
  $procId = $null; if ($null -ne $p) { try { $procId = [int]$p.Id } catch {} }
  $res = $null; if ($on) { $res = Obs-Post $obs }
  return @{ ok = $true; pid = $procId; activated = ($null -eq $procId); file = [string]$file; foreground = (Window-Info ([RcDesk]::GetForegroundWindow())); obs = $res }
}
function Do-FocusWindow($window, $obs) {
  $h = [IntPtr][long]$window
  if (-not [RcDesk]::IsWindow($h)) { throw 'window not found (closed?)' }
  $on = Obs-On $obs
  if ($on) { [RcUia]::WatchNone(); Obs-Pre $null $null $null }
  $ok = [RcDesk]::Focus($h)
  $res = $null; if ($on) { $res = Obs-Post $obs }
  return @{ ok = $true; focused = [bool]$ok; window = (Window-Info $h); foreground = (Window-Info ([RcDesk]::GetForegroundWindow())); obs = $res }
}
function Do-SetWindow($window, $x, $y, $w, $h, $state) {
  $hwnd = [IntPtr][long]$window; $cur = Window-Info $hwnd
  if ($null -eq $cur -or -not [RcDesk]::IsWindow($hwnd)) { throw 'window not found' }
  if ($state) {
    $cmd = 0
    switch ([string]$state) { 'maximize' { $cmd = 3 } 'minimize' { $cmd = 6 } 'restore' { $cmd = 9 } default { throw 'BAD_WINDOW_STATE' } }
    [void][RcDesk]::ShowWindow($hwnd, $cmd); Start-Sleep -Milliseconds 150
    return @{ ok = $true; window = (Window-Info $hwnd) }
  }
  $nx = if ($null -eq $x) { $cur.x } else { [int]$x }; $ny = if ($null -eq $y) { $cur.y } else { [int]$y }
  $nw = if ($null -eq $w) { $cur.w } else { [int]$w }; $nh = if ($null -eq $h) { $cur.h } else { [int]$h }
  if ($nw -lt 80 -or $nh -lt 40) { throw 'window size is too small' }
  $ok = [RcDesk]::MoveWindow($hwnd, $nx, $ny, $nw, $nh, $true); return @{ ok = [bool]$ok; window = (Window-Info $hwnd) }
}
function Do-CloseWindow($window) { $ok = [RcDesk]::PostMessage([IntPtr][long]$window, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero); return @{ ok = [bool]$ok } }
function Obs-On($obs) { return ($null -ne $obs) -and [bool]$obs.on }
# 按键/打字前确认前台属于目标窗口（同进程的附属对话框如另存为、打开也算，UWP 看内容进程）；
# 不是就切过去再查一次，还不是就不发——宁可报错，也不能把键打进别的程序
function Ensure-Target($target) {
  if ($null -eq $target -or [long]$target -eq 0) { return }
  $h = [IntPtr][long]$target
  if (-not [RcDesk]::IsWindow($h)) { throw ('目标窗口 ' + [string]$target + ' 不存在（已经关了？），按键未发送') }
  if ([RcDesk]::Fits([RcDesk]::GetForegroundWindow(), $h)) { return }
  [void][RcDesk]::Focus([RcDesk]::FocusTarget($h))
  Start-Sleep -Milliseconds 150
  $fg = [RcDesk]::GetForegroundWindow()
  if ([RcDesk]::Fits($fg, $h)) { return }
  $w = Window-Info $fg; $who = '无'; if ($null -ne $w) { $who = '「' + [string]$w.title + '」(' + [string]$w.process + ')' }
  throw ('目标窗口 ' + [string]$target + ' 没能拿到前台，现在的前台是' + $who + '，按键未发送')
}
# 后台打字 / 按键要投给谁：目标窗口（或它名下正开着的对话框）里拿着键盘焦点的那个控件
function Bg-Focus($target) {
  if ($null -eq $target -or [long]$target -eq 0) { throw 'BG_NEEDS_WINDOW' }
  $h = [IntPtr][long]$target
  if (-not [RcDesk]::IsWindow($h)) { throw ('目标窗口 ' + [string]$target + ' 不存在（已经关了？），按键未发送') }
  return @{ top = $h; child = [RcDesk]::FocusChild([RcDesk]::FocusTarget($h)) }
}
function Do-Type($text, $obs, $target, $delay, $delivery) {
  $hasTarget = ($null -ne $target -and [long]$target -ne 0)
  $locked = $false; if ($hasTarget -or [string]$delivery -eq 'background') { $locked = [RcDesk]::InputBlocked() }
  if ([string]$delivery -eq 'background' -or ($locked -and $hasTarget)) {
    $f = Bg-Focus $target
    $on = Obs-On $obs
    if ($on) { [RcUia]::WatchHandle($f.child); Obs-Pre $null $null $f.top }
    if ($script:fx) { $shown = ([string]$text); if ($shown.Length -gt 200) { $shown = $shown.Substring(0, 200) }; Emit @{ type = 'type'; text = $shown; password = $false; length = ([string]$text).Length; rect = $null; virtual = $true } }
    $n = [RcDesk]::BgType($f.child, [string]$text, 2)
    $res = $null; if ($on) { $res = Obs-Post $obs }
    $out = @{ ok = $true; chars = $n; sentTo = (Window-Info $f.top); foreground = (Window-Info ([RcDesk]::GetForegroundWindow())); obs = $res; delivery = 'background' }
    if ($locked) { $out.locked = $true }
    return $out
  }
  Ensure-Target $target
  $to = Window-Info ([RcDesk]::GetForegroundWindow())
  $on = Obs-On $obs
  if ($on) { [RcUia]::WatchNone(); Obs-Pre $null $null $null }
  if ($script:fx) {
    # 密码框只报长度，绝不把明文推到屏幕上
    $pw = $false; if (Fg-Ok) { try { $pw = [RcUia]::FocusIsPassword() } catch {} }
    $shown = ''; if (-not $pw) { $shown = ([string]$text); if ($shown.Length -gt 200) { $shown = $shown.Substring(0, 200) } }
    Emit @{ type = 'type'; text = $shown; password = $pw; length = ([string]$text).Length; rect = (Caret-Or-Focus) }
  }
  $gap = 10; if ($null -ne $delay) { $gap = [int]$delay }
  try { $n = [RcDesk]::TypeText([string]$text, $gap) }
  catch { $script:pre = $null; if ([RcDesk]::InputBlocked()) { throw 'INPUT_LOCKED' }; throw }
  $res = $null; if ($on) { $res = Obs-Post $obs }
  $out = @{ ok = $true; chars = $n; sentTo = $to; foreground = (Window-Info ([RcDesk]::GetForegroundWindow())); obs = $res }
  if ([RcDesk]::TypeInterrupted) { $out.interrupted = $true }
  return $out
}
function Do-Chord($mods, $key, $char, $obs, $label, $target, $delivery) {
  $m = New-Object System.Collections.Generic.List[uint16]
  foreach ($v in @($mods)) { if ($null -ne $v) { $m.Add([uint16]$v) } }
  $k = [uint16]0
  if ($char) { $ch = ([string]$char)[0]; $k = [RcDesk]::Vk($ch); if ([RcDesk]::NeedsShift($ch) -and -not $m.Contains(0x10)) { $m.Add(0x10) } }
  elseif ($null -ne $key) { $k = [uint16]$key }
  $hasTarget = ($null -ne $target -and [long]$target -ne 0)
  $locked = $false; if ($hasTarget -or [string]$delivery -eq 'background') { $locked = [RcDesk]::InputBlocked() }
  if ([string]$delivery -eq 'background' -or ($locked -and $hasTarget)) {
    if ($m.Count -gt 0) { throw 'BG_NO_CHORD' }
    $f = Bg-Focus $target
    $on = Obs-On $obs
    if ($on) { [RcUia]::WatchHandle($f.child); Obs-Pre $null $null $f.top }
    if ($script:fx -and $null -ne $label) { Emit @{ type = 'key'; keys = @($label); rect = $null; virtual = $true } }
    [RcDesk]::BgKey($f.child, $k)
    $res = $null; if ($on) { $res = Obs-Post $obs }
    $out = @{ ok = $true; sentTo = (Window-Info $f.top); foreground = (Window-Info ([RcDesk]::GetForegroundWindow())); obs = $res; delivery = 'background' }
    if ($locked) { $out.locked = $true }
    return $out
  }
  Ensure-Target $target
  $to = Window-Info ([RcDesk]::GetForegroundWindow())
  $on = Obs-On $obs
  if ($on) { [RcUia]::WatchNone(); Obs-Pre $null $null $null }
  if ($script:fx -and $null -ne $label) { Emit @{ type = 'key'; keys = @($label); rect = (Caret-Or-Focus) } }
  try { [RcDesk]::Chord($m.ToArray(), $k) }
  catch { $script:pre = $null; if ([RcDesk]::InputBlocked()) { throw 'INPUT_LOCKED' }; throw }
  $res = $null; if ($on) { $res = Obs-Post $obs }
  return @{ ok = $true; sentTo = $to; foreground = (Window-Info ([RcDesk]::GetForegroundWindow())); obs = $res }
}
function Read-Nodes($fk, $hwnd, $depth, $max, $anchor, $append, $preview) {
  foreach ($i in [RcUia]::Tree([string]$fk, $hwnd, $depth, $max, [int]$anchor, $append, $preview)) {
    $n = @{ ref = $i.ref; parent = $i.parent; level = $i.level; name = $i.name; controlType = $i.controlType; automationId = $i.automationId; className = $i.className; enabled = $i.enabled; offscreen = $i.offscreen; password = $i.password; x = $i.x; y = $i.y; w = $i.w; h = $i.h; hwnd = $i.hwnd; pid = $i.pid }
    if ($i.more -gt 0) { $n.more = $i.more }
    if ($null -ne $i.toggle) { $n.toggle = $i.toggle }
    if ($null -ne $i.expand) { $n.expand = $i.expand }
    if ($i.hasSelected) { $n.selected = $i.selected }
    if ($null -ne $i.value -and -not $i.password) { $n.value = $i.value }
    if ($i.settable) { $n.settable = $true }
    if ($i.focused) { $n.focused = $true }
    if ($i.invokable) { $n.invokable = $true }
    if ($i.scrollV -and $i.scrollH) { $n.scroll = 'both' } elseif ($i.scrollV) { $n.scroll = 'v' } elseif ($i.scrollH) { $n.scroll = 'h' }
    $n
  }
}
function Read-ActionState($window) {
  $h = [IntPtr][long]$window
  if ($h -eq [IntPtr]::Zero -or -not [RcDesk]::IsWindow($h) -or [RcDesk]::IsHungAppWindow($h)) { return }
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $targets = @([RcDesk]::Popups($h, 4) | ForEach-Object { $_.hwnd }) + @($window)
  foreach ($item in $targets) {
    $handle = [IntPtr][long]$item
    $popup = $handle -ne $h
    if ($popup) { @{ popup = $item } }
    if ($timer.ElapsedMilliseconds -gt 650 -or [RcDesk]::IsHungAppWindow($handle)) { continue }
    $limit = if ($popup) { 45 } else { 240 }
    try {
      $branches = @{}
      foreach ($n in (Read-Nodes '' $handle 10 $limit 0 $false $true)) {
        $inside = $branches.ContainsKey($n.parent)
        if ($inside -or $n.controlType -eq 'ComboBox' -or $n.controlType -eq 'MenuItem' -or $n.expand -eq 'Expanded') { $branches[$n.ref] = $true }
        if ($n.offscreen) { continue }
        if ($n.focused -or $n.expand -eq 'Expanded' -or (($popup -or $inside) -and $n.name) -or $n.controlType -eq 'ComboBox') {
          $n.Remove('ref'); $n.Remove('parent')
          $n
        }
      }
    } catch { if ([RcDesk]::Stopped()) { throw } }
  }
}
function Do-UiaTree($fk, $window, $depth, $max, $anchor) {
  if ($anchor -and -not $window) {
    $window = [RcUia]::RefWindow([string]$fk, [int]$anchor)
    if (-not $window) { throw 'STALE_REF_OLD' }
  }
  $hwnd = if ($null -ne $window -and [long]$window -ne 0) { [IntPtr][long]$window } else { [RcDesk]::GetForegroundWindow() }
  if ($hwnd -eq [IntPtr]::Zero) { throw 'no foreground window' }
  if ([RcDesk]::IsHungAppWindow($hwnd)) { throw 'that window is not responding (hung); UI Automation would block - try again later' }
  $depth = [Math]::Max(0, [Math]::Min(12, [int]$depth)); $max = [Math]::Max(1, [Math]::Min(1000, [int]$max))
  $nodes = @(Read-Nodes $fk $hwnd $depth $max $anchor $false $false)
  $result = @{ ok = $true; window = (Window-Info $hwnd); nodes = $nodes; truncated = [RcUia]::LastTruncated; depthCut = [RcUia]::LastDepthCut; depth = $depth; root_ref = $anchor; popups = @() }
  if (-not $anchor) {
    foreach ($pp in [RcDesk]::Popups($hwnd, 4)) {
      $popup = @{ hwnd = $pp.hwnd; title = $pp.title; className = $pp.cls; nodes = @() }
      $h = [IntPtr][long]$pp.hwnd
      if (-not [RcDesk]::IsHungAppWindow($h)) {
        try {
          $popup.nodes = @(Read-Nodes $fk $h $depth ([Math]::Min(100,$max)) 0 $true $false)
          $popup.truncated = [RcUia]::LastTruncated -or [RcUia]::LastDepthCut
        } catch { if ([RcDesk]::Stopped()) { throw } }
      }
      $result.popups += $popup
    }
  }
  return $result
}
function Do-UiaAction($fk, $ref, $action, $value, $obs) {
  $key = [int]$ref
  $on = Obs-On $obs
  if ($on) {
    [RcUia]::WatchRef([string]$fk, $key)
    # 控件动作不要求窗口在前台、也不要求没被挡住：比对范围取读到这个 ref 的那个窗口自己画的内容
    $rw = [IntPtr][long]([RcUia]::RefWindow([string]$fk, $key))
    $bgw = $null; if ($rw -ne [IntPtr]::Zero -and [RcDesk]::GetForegroundWindow() -ne $rw) { $bgw = $rw }
    Obs-Pre $null $null $bgw
  }
  if ($script:fx) {
    $rr = $null; try { $q = [RcUia]::RefRect([string]$fk, $key); $rr = @{ x = $q[0]; y = $q[1]; w = $q[2]; h = $q[3] } } catch {}
    Emit @{ type = 'target'; rect = $rr; action = [string]$action; name = [RcUia]::RefName([string]$fk, $key) }
  }
  try { [RcUia]::ActRef([string]$fk, $key, [string]$action, [string]$value) } catch { $script:pre = $null; throw }
  $res = $null; if ($on) { $res = Obs-Post $obs }
  if ($action -eq 'scroll_into_view') {
    $q = [RcUia]::RefRect([string]$fk, $key)
    $ax = $q[0] + ($q[2] -shr 1); $ay = $q[1] + ($q[3] -shr 1)
    $rw = [IntPtr][long][RcUia]::RefWindow([string]$fk, $key)
    $front = [RcDesk]::Fits([RcDesk]::GetForegroundWindow(), $rw) -and -not [RcDesk]::InputBlocked()
    if (-not [RcUia]::VisibleAt([string]$fk, $key, $ax, $ay, $front)) { throw 'SCROLL_CLIPPED' }
  }
  return @{ ok = $true; ref = $key; action = [string]$action; obs = $res; hwnd = [RcUia]::RefWindow([string]$fk, $key) }
}
# 这一步要动的是哪个程序（「按应用授权」时先问这个）
function App-Info($h) {
  if ($null -eq $h -or $h -eq [IntPtr]::Zero) { return $null }
  $root = [RcDesk]::GetAncestor($h, 2); if ($root -eq [IntPtr]::Zero) { $root = $h }
  $w = Window-Info $root
  if ($null -eq $w) { return $null }
  $path = $w.path; $name = $w.process
  $pids = [RcDesk]::AppPids($root)
  if ($pids.Count -gt 0 -and [int]$pids[0] -ne [int]$w.pid) { try { $pr = Get-Process -Id ([int]$pids[0]) -ErrorAction Stop; $name = $pr.ProcessName; try { $path = $pr.Path } catch {} } catch {} }
  $desc = ''; if ($path) { try { $desc = [string][System.Diagnostics.FileVersionInfo]::GetVersionInfo([string]$path).FileDescription } catch {} }
  return @{ hwnd = [long]$root; title = $w.title; process = $name; path = $path; description = $desc; elevated = [RcDesk]::Higher([uint32]$w.pid) }
}
function Do-Probe($c) {
  $h = [IntPtr]::Zero
  switch ([string]$c.what) {
    'window' { if ($null -ne $c.window -and [long]$c.window -ne 0) { $h = [IntPtr][long]$c.window } else { $h = [RcDesk]::GetForegroundWindow() } }
    'ref'    { $h = [IntPtr][long]([RcUia]::RefWindow([string]$c.fk, [int]$c.ref)) }
    'point'  {
      if ([string]$c.delivery -eq 'background' -and $null -ne $c.win -and [long]$c.win -ne 0) { $h = [IntPtr][long]$c.win }
      else { $p = Resolve-Point $c $null; $h = [RcDesk]::RootAt($p.x, $p.y) }
    }
    default  { $h = [RcDesk]::GetForegroundWindow() }
  }
  return @{ ok = $true; app = (App-Info $h); locked = [RcDesk]::InputBlocked() }
}
# 急停与真人输入的钩子：源码在另一个文件里，装不上（被安全软件拦、系统不允许）不影响别的功能
function Do-Hooks($c) {
  if (-not $script:hooks -and -not $script:hookTried) {
    $script:hookTried = $true
    try {
      Add-Type -TypeDefinition ([System.IO.File]::ReadAllText([string]$c.file)) -ReferencedAssemblies System.Windows.Forms
      [RcHook]::Start()
      for ($i = 0; $i -lt 40 -and -not [RcHook]::Started; $i++) { Start-Sleep -Milliseconds 25 }
      $script:hooks = [bool][RcHook]::Ready
      if ($script:hooks) {
        [RcDesk]::StopCheck = [Delegate]::CreateDelegate([Func[bool]], [RcHook].GetMethod('Stopped'))
        [RcDesk]::HumanKeys = [Delegate]::CreateDelegate([Func[int]], [RcHook].GetMethod('KeyCount'))
      } else { $script:hookError = 'hook install failed' }
    } catch { $script:hooks = $false; $script:hookError = $_.Exception.Message }
  }
  if ($script:hooks) { [RcHook]::EscOn = [bool]$c.esc }
  return @{ ok = $true; hooks = [bool]$script:hooks; error = [string]$script:hookError }
}
$script:maxPx = 1568; $script:maxTok = 1568; $script:fx = $false
$script:hooks = $false; $script:hookTried = $false; $script:hookError = ''; $script:sigWin = $null; $script:vptr = $null
# 会动到东西的指令：急停生效期间一律不做；做的时候告诉钩子「正在动手」（这段时间按 Esc 才算急停）
$actingOps = @('pointer', 'type', 'chord', 'launch', 'focus_window', 'set_window', 'close_window', 'uia_action')
[Console]::Out.WriteLine('{"ready":true}')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim() -eq '') { continue }
  $c = $null
  try { $c = $line | ConvertFrom-Json } catch { [Console]::Out.WriteLine('{"id":0,"ok":false,"error":"bad json"}'); continue }
  $id = $c.id; $r = $null
  $acting = $actingOps -contains [string]$c.op
  try {
    if ($null -ne $c.maxPx) { $script:maxPx = [int]$c.maxPx; $script:maxTok = [int]$c.maxTok }
    $script:fx = [bool]$c.emitEvents
    if ($acting -and [RcDesk]::Stopped()) { throw 'ESC_STOP' }
    if ($acting -and $script:hooks) { [RcHook]::Begin() }
    try {
      switch ($c.op) {
        'shot'     { $r = Do-Shot $c.display $c.grid $c.window $c.native $c.popups }
        'zoom'     { $r = Do-Zoom $c.display $c.window $c.ox $c.oy $c.rx $c.ry $c.rw $c.rh }
        'pointer'  { $r = Do-Pointer $c }
        'type'     { $r = Do-Type $c.text $c.obs $c.target $c.delay $c.delivery }
        'chord'    { $r = Do-Chord $c.mods $c.key $c.char $c.obs $c.label $c.target $c.delivery }
        'displays' { $r = @{ ok = $true; displays = (Do-Displays) } }
        'cursor'   { $r = Do-Cursor }
        'windows'  { $r = @{ ok = $true; windows = (Do-Windows) } }
        'active'   { $r = @{ ok = $true; window = (Do-Active) } }
        'processes'{ $r = @{ ok = $true; processes = (Do-Processes) } }
        'launch'   { $r = Do-Launch $c.file $c.argline $c.cwd $c.obs }
        'focus_window' { $r = Do-FocusWindow $c.window $c.obs }
        'set_window' { $r = Do-SetWindow $c.window $c.x $c.y $c.w $c.h $c.state }
        'close_window' { $r = Do-CloseWindow $c.window }
        'uia_tree' { $r = Do-UiaTree $c.fk $c.window $c.depth $c.max $c.root_ref }
        'uia_action' { $r = Do-UiaAction $c.fk $c.ref $c.action $c.value $c.obs }
        'action_state' { $r = @{ ok = $true; items = @(Read-ActionState $c.window) } }
        'probe'    { $r = Do-Probe $c }
        'hooks'    { $r = Do-Hooks $c }
        'status'   { $r = @{ ok = $true; locked = [RcDesk]::InputBlocked(); hooks = [bool]$script:hooks } }
        default    { $r = @{ ok = $false; error = ('unknown op: ' + [string]$c.op) } }
      }
    } finally { if ($acting -and $script:hooks) { [RcHook]::End() } }
  } catch { $r = @{ ok = $false; error = $_.Exception.Message } }
  $r["id"] = $id
  # 真人按键 / 点击的累计次数：上层据此提醒「截图之后用户自己动过」
  if ($script:hooks) { $r["hum"] = @([int][RcHook]::Keys, [int][RcHook]::Clicks) }
  [Console]::Out.WriteLine(($r | ConvertTo-Json -Compress -Depth 6))
}
`;
