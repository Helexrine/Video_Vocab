// PotPlayer 侧栏小原型：验证两件事
//   1. 能否稳定读取 PotPlayer 的进度、暂停状态、当前影片，并控制跳转
//   2. “假全屏”能否隐藏边框、盖住任务栏，并完整恢复
// 用系统自带的 .NET Framework 编译器编译（C# 5），不需要安装任何东西。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

static class Native
{
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT
    {
        public int L, T, R, B;
        public Rectangle ToRect() { return Rectangle.FromLTRB(L, T, R, B); }
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct WINDOWPLACEMENT { public int length, flags, showCmd, minX, minY, maxX, maxY; public RECT normal; }
    [StructLayout(LayoutKind.Sequential)]
    public struct COPYDATASTRUCT { public IntPtr dwData; public int cbData; public IntPtr lpData; }
    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X, Y; }

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, IntPtr l);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumProc p, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
    [DllImport("user32.dll")] public static extern bool SetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int ht, uint f);
    [DllImport("user32.dll")] public static extern int SetWindowRgn(IntPtr h, IntPtr rgn, bool redraw);
    [DllImport("gdi32.dll")] public static extern IntPtr CreateRectRgn(int l, int t, int r, int b);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)] public static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)] public static extern IntPtr SetWindowLongPtr(IntPtr h, int i, IntPtr v);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", SetLastError = true)]
    public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint f, uint ms, out IntPtr res);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint mod, uint vk);
    [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h, int id);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);

    public const int GWL_STYLE = -16, GWL_EXSTYLE = -20;
    public const long WS_CAPTION = 0xC00000, WS_THICKFRAME = 0x40000, WS_EX_TOPMOST = 8;
    public const long WS_EX_EDGES = 0x1 | 0x100 | 0x200 | 0x20000; // 各种立体边
    public static readonly IntPtr TOPMOST = new IntPtr(-1), NOTOPMOST = new IntPtr(-2);
    public const uint NOSIZE = 1, NOMOVE = 2, NOZORDER = 4, NOACTIVATE = 0x10, FRAMECHANGED = 0x20;

    public static string Class(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
    public static string Text(IntPtr h) { var s = new StringBuilder(1024); GetWindowText(h, s, 1024); return s.ToString(); }
    public static Rectangle Rect(IntPtr h) { RECT r; GetWindowRect(h, out r); return r.ToRect(); }
    public static long Style(IntPtr h, int i) { return GetWindowLongPtr(h, i).ToInt64(); }
}

// 接收 PotPlayer 用 WM_COPYDATA 回传的字符串
class Receiver : NativeWindow
{
    public readonly Dictionary<int, string> Got = new Dictionary<int, string>();
    public Receiver() { CreateHandle(new CreateParams()); }
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x4A)
        {
            var c = (Native.COPYDATASTRUCT)Marshal.PtrToStructure(m.LParam, typeof(Native.COPYDATASTRUCT));
            if (c.cbData >= 0 && c.cbData < 65536)
            {
                var b = new byte[c.cbData];
                if (c.cbData > 0) Marshal.Copy(c.lpData, b, 0, b.Length);
                Got[c.dwData.ToInt32()] = Encoding.UTF8.GetString(b).TrimEnd('\0');
            }
            m.Result = new IntPtr(1);
            return;
        }
        base.WndProc(ref m);
    }
}

class Pot
{
    public const int TOTAL = 0x5002, CUR = 0x5004, SEEK = 0x5005, STATUS = 0x5006, SETSTATUS = 0x5007, FILE = 0x6020;
    public readonly IntPtr H;
    readonly Receiver rx;
    public int Failures;
    public Pot(IntPtr h, Receiver r) { H = h; rx = r; }

    public static List<IntPtr> FindAll()
    {
        var l = new List<IntPtr>();
        Native.EnumWindows(delegate(IntPtr h, IntPtr x)
        {
            string c = Native.Class(h);
            if ((c == "PotPlayer64" || c == "PotPlayer") && Native.IsWindowVisible(h)) l.Add(h);
            return true;
        }, IntPtr.Zero);
        return l;
    }
    // 带超时，PotPlayer 卡住时不会拖死侧栏。失败返回 null
    public int? Send(int cmd, long v)
    {
        IntPtr r;
        if (Native.SendMessageTimeout(H, 0x400, new IntPtr(cmd), new IntPtr(v), 2, 500, out r) == IntPtr.Zero) { Failures++; return null; }
        return unchecked((int)r.ToInt64());
    }
    public int? Position { get { return Send(CUR, 0); } }
    public int? Status { get { return Send(STATUS, 0); } } // -1/0 停止，1 暂停，2 播放
    public string File()
    {
        rx.Got.Remove(FILE);
        Send(FILE, rx.Handle.ToInt64());
        var w = Stopwatch.StartNew();
        while (!rx.Got.ContainsKey(FILE) && w.ElapsedMilliseconds < 300) { Application.DoEvents(); Thread.Sleep(5); }
        string s;
        return rx.Got.TryGetValue(FILE, out s) ? s : null;
    }
}

// PotPlayer 大约每 500ms 才更新一次时间，两次更新之间按系统时钟推算
class PlayClock
{
    int raw = -1; long at; bool playing;
    readonly Stopwatch w = Stopwatch.StartNew();
    public int LastRaw { get { return raw; } }
    public void Update(int pos, bool isPlaying)
    {
        if (pos != raw || isPlaying != playing) { raw = pos; at = w.ElapsedMilliseconds; playing = isPlaying; }
    }
    // 超过 1.5 秒没有新时间就停止推算，避免缓冲时越跑越远
    public long Now { get { return playing ? raw + Math.Min(1500, w.ElapsedMilliseconds - at) : raw; } }
}

class Backdrop : Form
{
    public Backdrop() { FormBorderStyle = FormBorderStyle.None; BackColor = Color.Black; ShowInTaskbar = false; StartPosition = FormStartPosition.Manual; }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x08000000; return p; } }
}

// 假全屏：记下原来的样子，改完可以完整恢复
class FakeFullscreen
{
    public readonly IntPtr H;
    readonly long style, ex;
    Native.WINDOWPLACEMENT place;
    readonly Rectangle original;
    public readonly Rectangle Mon;
    readonly Backdrop back = new Backdrop();
    public bool Active;
    public FakeFullscreen(IntPtr h)
    {
        H = h; style = Native.Style(h, Native.GWL_STYLE); ex = Native.Style(h, Native.GWL_EXSTYLE);
        place.length = Marshal.SizeOf(typeof(Native.WINDOWPLACEMENT));
        Native.GetWindowPlacement(h, ref place);
        original = Native.Rect(h);
        Mon = Screen.FromHandle(h).Bounds;
    }
    public bool AlreadyFullscreen { get { return original.Contains(Mon) && (style & Native.WS_CAPTION) != Native.WS_CAPTION; } }

    public void Enter()
    {
        Active = true;
        if (place.showCmd != 1) Native.ShowWindow(H, 9); // 最大化时先还原，否则改不了大小
        Native.SetWindowLongPtr(H, Native.GWL_STYLE, new IntPtr(Native.Style(H, Native.GWL_STYLE) & ~(Native.WS_CAPTION | Native.WS_THICKFRAME)));
        Native.SetWindowLongPtr(H, Native.GWL_EXSTYLE, new IntPtr(Native.Style(H, Native.GWL_EXSTYLE) & ~Native.WS_EX_EDGES));
        back.Bounds = Mon; back.Show(); back.Bounds = Mon;
    }
    // 第一种做法：只去掉系统边框
    public void PlaceSimple(Rectangle target)
    {
        Native.SetWindowRgn(H, IntPtr.Zero, true);
        Move(target);
    }
    // 第二种做法：把窗口放大一圈，让画面正好填满目标区域，标题栏和控制栏移到区域外并裁掉
    public string PlaceOverscan(Rectangle target)
    {
        PlaceSimple(target);
        Pump(250);
        var log = new StringBuilder();
        for (int i = 0; i < 3; i++)
        {
            IntPtr v = VideoChild(H);
            if (v == IntPtr.Zero) return "找不到画面子窗口";
            Rectangle o = Native.Rect(H), c = Native.Rect(v);
            log.AppendFormat("窗口 {0} 画面 {1}; ", o, c);
            if (c == target) break;
            Move(Rectangle.FromLTRB(o.Left + target.Left - c.Left, o.Top + target.Top - c.Top, o.Right + target.Right - c.Right, o.Bottom + target.Bottom - c.Bottom));
            Pump(250);
        }
        Rectangle f = Native.Rect(H);
        Native.SetWindowRgn(H, Native.CreateRectRgn(target.Left - f.Left, target.Top - f.Top, target.Right - f.Left, target.Bottom - f.Top), true);
        return log.ToString();
    }
    void Move(Rectangle r)
    {
        Native.SetWindowPos(H, Native.TOPMOST, r.X, r.Y, r.Width, r.Height, Native.FRAMECHANGED | Native.NOACTIVATE);
        Native.SetWindowPos(back.Handle, H, 0, 0, 0, 0, Native.NOMOVE | Native.NOSIZE | Native.NOACTIVATE);
    }
    public string Exit()
    {
        if (!Active) return "未进入";
        Active = false;
        back.Hide();
        Native.SetWindowRgn(H, IntPtr.Zero, true);
        Native.SetWindowLongPtr(H, Native.GWL_STYLE, new IntPtr(style));
        Native.SetWindowLongPtr(H, Native.GWL_EXSTYLE, new IntPtr(ex));
        Native.SetWindowPos(H, (ex & Native.WS_EX_TOPMOST) != 0 ? Native.TOPMOST : Native.NOTOPMOST, original.X, original.Y, original.Width, original.Height, Native.FRAMECHANGED | Native.NOACTIVATE);
        Native.SetWindowPlacement(H, ref place);
        Pump(300);
        bool ok = Native.Rect(H) == original && Native.Style(H, Native.GWL_STYLE) == style;
        return (ok ? "完全一致" : "有差异") + "，原 " + original + " 现 " + Native.Rect(H);
    }
    // 面积最大的可见子窗口，当作画面
    public static IntPtr VideoChild(IntPtr h)
    {
        IntPtr best = IntPtr.Zero; long area = 0;
        Native.EnumChildWindows(h, delegate(IntPtr c, IntPtr x)
        {
            if (Native.IsWindowVisible(c)) { var r = Native.Rect(c); long a = (long)r.Width * r.Height; if (a > area) { area = a; best = c; } }
            return true;
        }, IntPtr.Zero);
        return best;
    }
    public static void Pump(int ms) { var w = Stopwatch.StartNew(); while (w.ElapsedMilliseconds < ms) { Application.DoEvents(); Thread.Sleep(5); } }
}


class Sidebar : Form
{
    readonly Receiver rx = new Receiver();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    readonly Label info = new Label();
    readonly Button fs = new Button(), col = new Button();
    readonly bool hot;
    public Pot P; PlayClock clock = new PlayClock();
    FakeFullscreen fake; bool collapsed; string file, note = ""; int tick;
    public const int WidthPct = 24;

    public Sidebar(bool interactive)
    {
        hot = interactive;
        Text = "生词侧栏原型"; FormBorderStyle = FormBorderStyle.None; StartPosition = FormStartPosition.Manual;
        BackColor = Color.FromArgb(250, 250, 248); ForeColor = Color.FromArgb(40, 40, 40);
        Font = new Font("Microsoft YaHei UI", 10f); TopMost = true; AutoScaleMode = AutoScaleMode.None;
        var bar = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, Padding = new Padding(10) };
        Add(bar, fs, "进入假全屏", delegate { ToggleFake(); });
        Add(bar, col, "收起 / 展开", delegate { ToggleCollapse(); });
        Add(bar, new Button(), "播放 / 暂停", delegate { if (P != null) P.Send(Pot.SETSTATUS, 0); });
        Add(bar, new Button(), "后退 5 秒", delegate { Seek(-5000); });
        Add(bar, new Button(), "前进 5 秒", delegate { Seek(5000); });
        Add(bar, new Button(), "退出", delegate { Close(); });
        info.Dock = DockStyle.Fill; info.Padding = new Padding(16);
        Controls.Add(info); Controls.Add(bar);
        Dock_();
        timer.Interval = 100; timer.Tick += delegate { Poll(); };
        if (interactive) timer.Start();
    }
    static void Add(Control bar, Button b, string t, EventHandler h)
    {
        b.Text = t; b.AutoSize = true; b.FlatStyle = FlatStyle.Flat; b.Margin = new Padding(4); b.Click += h; bar.Controls.Add(b);
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    // 点侧栏不抢焦点，PotPlayer 的空格等快捷键照常可用
    protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x08000000; return p; } }
    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        if (hot && !Native.RegisterHotKey(Handle, 1, 3, (uint)Keys.V)) note = "快捷键 Ctrl+Alt+V 被别的程序占用";
        if (hot) Native.RegisterHotKey(Handle, 2, 3, (uint)Keys.B);
    }
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x312) { if (m.WParam.ToInt32() == 1) ToggleFake(); else ToggleCollapse(); return; }
        base.WndProc(ref m);
    }
    void Dock_()
    {
        var a = Screen.PrimaryScreen.WorkingArea; int w = a.Width * WidthPct / 100;
        Bounds = new Rectangle(a.Right - w, a.Top, w, a.Height);
    }
    void Seek(int d) { if (P != null) P.Send(Pot.SEEK, Math.Max(0, clock.Now + d)); }

    public static Rectangle VideoArea(Rectangle m) { return new Rectangle(m.X, m.Y, m.Width - m.Width * WidthPct / 100, m.Height); }
    public static Rectangle SideArea(Rectangle m) { int w = m.Width * WidthPct / 100; return new Rectangle(m.Right - w, m.Y, w, m.Height); }

    void ToggleFake()
    {
        if (P == null) return;
        if (fake != null) { note = "恢复：" + fake.Exit(); fake = null; collapsed = false; fs.Text = "进入假全屏"; Show(); Dock_(); return; }
        var f = new FakeFullscreen(P.H);
        if (f.AlreadyFullscreen) { note = "PotPlayer 正在自己的全屏里，请先按 Enter 退出"; return; }
        if (Native.IsIconic(P.H)) { note = "PotPlayer 已最小化"; return; }
        fake = f; fs.Text = "退出假全屏";
        f.Enter(); Layout_();
        Native.SetForegroundWindow(P.H);
    }
    void ToggleCollapse() { if (fake == null) return; collapsed = !collapsed; Layout_(); }
    void Layout_()
    {
        note = fake.PlaceOverscan(collapsed ? fake.Mon : VideoArea(fake.Mon));
        if (collapsed) Hide();
        else { Bounds = SideArea(fake.Mon); Show(); Native.SetWindowPos(Handle, Native.TOPMOST, 0, 0, 0, 0, Native.NOMOVE | Native.NOSIZE | Native.NOACTIVATE); }
    }
    void Poll()
    {
        if (P == null || !Native.IsWindow(P.H))
        {
            if (fake != null) { fake.Exit(); fake = null; collapsed = false; fs.Text = "进入假全屏"; Show(); Dock_(); }
            var l = Pot.FindAll();
            P = l.Count > 0 ? new Pot(l[0], rx) : null; clock = new PlayClock(); file = null;
            if (P == null) { info.Text = "没有找到 PotPlayer。\n请打开一部影片。"; return; }
        }
        int? pos = P.Position, st = P.Status;
        if (pos == null || st == null) { info.Text = "PotPlayer 没有回应（如果它以管理员身份运行，请用普通方式打开）"; return; }
        clock.Update(pos.Value, st == 2);
        if (tick++ % 10 == 0) file = P.File();
        int total = P.Send(Pot.TOTAL, 0) ?? 0;
        info.Text = "状态：" + (st == 2 ? "播放中" : st == 1 ? "已暂停" : "停止") +
            "\n进度：" + T(clock.Now) + " / " + T(total) +
            "\n\n影片：\n" + (file ?? "（没有读到路径）标题：" + Native.Text(P.H)) +
            "\n\nCtrl+Alt+V 假全屏\nCtrl+Alt+B 收起 / 展开\n\n" + note;
    }
    static string T(long ms) { var t = TimeSpan.FromMilliseconds(ms); return string.Format("{0:00}:{1:00}:{2:00}.{3}", (int)t.TotalHours, t.Minutes, t.Seconds, t.Milliseconds / 100); }
    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        timer.Stop();
        if (fake != null) { fake.Exit(); fake = null; }
        base.OnFormClosing(e);
    }
    public void ShowStatic(string t) { info.Text = t; }
}

static class AutoTest
{
    static StringBuilder log = new StringBuilder();
    static string dir;
    static void L(string f, params object[] a) { string s = a.Length == 0 ? f : string.Format(f, a); log.AppendLine(s); Console.WriteLine(s); File.WriteAllText(Path.Combine(dir, "report.txt"), log.ToString(), Encoding.UTF8); }

    static string FindExe()
    {
        foreach (var n in new[] { "PotPlayerMini64.exe", "PotPlayer64.exe", "PotPlayerMini.exe", "PotPlayer.exe" })
        {
            foreach (var root in new[] { Registry.CurrentUser, Registry.LocalMachine })
                using (var k = root.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + n))
                {
                    var v = k == null ? null : k.GetValue(null) as string;
                    if (v != null && File.Exists(v.Trim('"'))) return v.Trim('"');
                }
            foreach (var d in new[] { @"DAUM\PotPlayer", "PotPlayer" })
                foreach (var pf in new[] { "ProgramW6432", "ProgramFiles(x86)" })
                {
                    string p = Path.Combine(Environment.GetEnvironmentVariable(pf) ?? @"C:\Program Files", d, n);
                    if (File.Exists(p)) return p;
                }
        }
        return null;
    }
    static bool Wait(Func<bool> f, int ms) { var w = Stopwatch.StartNew(); while (w.ElapsedMilliseconds < ms) { if (f()) return true; FakeFullscreen.Pump(10); } return false; }

    public static int Run(string outDir, string clip, string exe)
    {
        dir = outDir; Directory.CreateDirectory(dir);
        exe = exe ?? FindExe();
        L("系统 {0}  屏幕 {1}", Environment.OSVersion, Screen.PrimaryScreen.Bounds);
        if (exe == null) { L("失败：找不到 PotPlayer，用 --exe 指定路径"); return 2; }
        L("PotPlayer {0}  版本 {1}", exe, FileVersionInfo.GetVersionInfo(exe).FileVersion);
        // 中文加空格的文件名，顺便检查路径编码
        string movie = Path.Combine(dir, "测试 影片.mp4"); File.Copy(clip, movie, true);
        var before = Pot.FindAll();
        Process.Start(new ProcessStartInfo(exe, "\"" + movie + "\" /new") { UseShellExecute = false });
        IntPtr h = IntPtr.Zero;
        Wait(delegate { foreach (var x in Pot.FindAll()) if (!before.Contains(x)) { h = x; return true; } return false; }, 15000);
        if (h == IntPtr.Zero) { L("失败：没有等到新的 PotPlayer 窗口"); return 3; }
        var rx = new Receiver(); var p = new Pot(h, rx); FakeFullscreen ff = null; Sidebar side = null;
        try
        {
            L("窗口类名 {0}  标题 {1}", Native.Class(h), Native.Text(h));
            L("开始播放: {0}", Wait(delegate { return p.Status == 2 && p.Position > 0; }, 10000));
            string got = p.File();
            L("影片路径: {0}  与实际一致: {1}", got ?? "(无)", string.Equals(got, movie, StringComparison.OrdinalIgnoreCase));
            L("总时长 ms: {0}", p.Send(Pot.TOTAL, 0));
            Timing(p); Pause(p); Seeks(p);
            Tree(h);
            L("--- 假全屏 ---");
            ff = new FakeFullscreen(h);
            if (ff.AlreadyFullscreen) { L("失败：PotPlayer 启动就是全屏"); return 4; }
            side = new Sidebar(false); side.ShowStatic("生词侧栏（原型占位）\n\nreluctant\n不情愿的\n\nmeticulous\n一丝不苟的");
            ff.Enter(); var left = Sidebar.VideoArea(ff.Mon);
            side.Bounds = Sidebar.SideArea(ff.Mon); side.Show();
            ff.PlaceSimple(left); side.BringToFront(); Native.SetForegroundWindow(h); Shot("1-只去系统边框", ff.Mon, left);
            L("放大裁切: {0}", ff.PlaceOverscan(left)); side.BringToFront(); Shot("2-放大裁切", ff.Mon, left);
            side.Hide(); L("收起满屏: {0}", ff.PlaceOverscan(ff.Mon)); Shot("3-收起", ff.Mon, ff.Mon);
            side.Show(); ff.PlaceOverscan(left); side.BringToFront(); Shot("4-重新展开", ff.Mon, left);
            L("退出后恢复: {0}", ff.Exit()); side.Hide();
            L("消息超时次数: {0}", p.Failures);
            return 0;
        }
        catch (Exception e) { L("异常: {0}", e.ToString()); return 1; }
        finally
        {
            if (ff != null) ff.Exit();
            if (side != null) side.Dispose();
            // 只关掉本次测试自己打开的窗口。SDK 的关闭命令 0x5009 只会停止播放，所以用 WM_CLOSE
            Native.PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero);
            L("测试窗口已关闭: {0}", Wait(delegate { return !Native.IsWindow(h); }, 5000));
        }
    }
    static void Timing(Pot p)
    {
        var w = Stopwatch.StartNew(); int last = p.Position ?? 0; long lastAt = 0; var gaps = new List<long>(); var clock = new PlayClock(); var errs = new List<long>();
        bool first = true;
        while (w.ElapsedMilliseconds < 8000)
        {
            int? r = p.Position; if (r == null) continue;
            if (r != last)
            {
                // 新时间到达前，推算值与它的差就是推算误差
                if (!first) { errs.Add(Math.Abs(clock.Now - r.Value)); gaps.Add(w.ElapsedMilliseconds - lastAt); }
                first = false; last = r.Value; lastAt = w.ElapsedMilliseconds;
            }
            if (!first) clock.Update(r.Value, true);
            FakeFullscreen.Pump(5);
        }
        gaps.Sort(); errs.Sort();
        if (gaps.Count == 0) { L("进度没有变化"); return; }
        L("进度更新 {0} 次，间隔中位 {1} ms，最大 {2} ms；推算误差中位 {3} ms，最大 {4} ms", gaps.Count, gaps[gaps.Count / 2], gaps[gaps.Count - 1], errs[errs.Count / 2], errs[errs.Count - 1]);
    }
    static void Pause(Pot p)
    {
        var w = Stopwatch.StartNew(); p.Send(Pot.SETSTATUS, 1); bool a = Wait(delegate { return p.Status == 1; }, 3000); long t = w.ElapsedMilliseconds;
        FakeFullscreen.Pump(700); int? x = p.Position; FakeFullscreen.Pump(1000); int? y = p.Position;
        L("暂停: {0}，{1} ms；暂停后进度不动: {2}", a, t, x == y);
        w.Restart(); p.Send(Pot.SETSTATUS, 2); a = Wait(delegate { return p.Status == 2; }, 3000); L("继续: {0}，{1} ms", a, w.ElapsedMilliseconds);
    }
    static void Seeks(Pot p)
    {
        // 测试片每 10 秒一个关键帧，跳到中间位置可以看出是否只能落在关键帧
        p.Send(Pot.SETSTATUS, 1); FakeFullscreen.Pump(500);
        foreach (int t in new[] { 33000, 47500, 16200 })
        {
            int old = p.Position ?? 0; var w = Stopwatch.StartNew(); p.Send(Pot.SEEK, t);
            Wait(delegate { return p.Position != old; }, 3000); long ms = w.ElapsedMilliseconds; FakeFullscreen.Pump(900);
            L("跳转到 {0}: 实际 {1}，差 {2} ms，{3} ms 后生效", t, p.Position, p.Position - t, ms);
        }
        p.Send(Pot.SETSTATUS, 2);
    }
    static void Tree(IntPtr h)
    {
        L("--- 窗口结构 --- 主窗口 {0} style {1:X} ex {2:X}", Native.Rect(h), Native.Style(h, -16), Native.Style(h, -20));
        Native.EnumChildWindows(h, delegate(IntPtr c, IntPtr x) { L("  {0:X} 父 {1:X} {2} [{3}] {4} 可见 {5}", c.ToInt64(), Native.GetParent(c).ToInt64(), Native.Class(c), Native.Text(c), Native.Rect(c), Native.IsWindowVisible(c)); return true; }, IntPtr.Zero);
    }
    static void Shot(string name, Rectangle mon, Rectangle target)
    {
        FakeFullscreen.Pump(1500);
        using (var b = new Bitmap(mon.Width, mon.Height))
        {
            using (var g = Graphics.FromImage(b)) g.CopyFromScreen(mon.Location, Point.Empty, mon.Size);
            b.Save(Path.Combine(dir, name + ".png"), ImageFormat.Png);
            // 测试片最外圈是洋红色，找它的外框，就知道画面有没有被切掉或留边
            int l = int.MaxValue, t = int.MaxValue, r = -1, bt = -1;
            for (int y = 0; y < b.Height; y += 2) for (int x = 0; x < b.Width; x += 2)
                { var c = b.GetPixel(x, y); if (c.R > 200 && c.B > 200 && c.G < 70) { l = Math.Min(l, x); t = Math.Min(t, y); r = Math.Max(r, x); bt = Math.Max(bt, y); } }
            L("[{0}] 目标区域 {1}；画面外框 {2}", name, target, r < 0 ? "未检测到" : Rectangle.FromLTRB(l, t, r, bt).ToString());
        }
        var tb = Native.FindWindow("Shell_TrayWnd", null);
        if (tb != IntPtr.Zero)
        {
            var q = Native.Rect(tb); IntPtr top = Native.GetAncestor(Native.WindowFromPoint(new Native.POINT { X = q.X + q.Width / 2, Y = q.Y + q.Height / 2 }), 2);
            L("    任务栏位置最上层窗口: {0}，任务栏被盖住: {1}", Native.Class(top), top != tb);
        }
    }
}

static class Program
{
    [STAThread]
    static int Main(string[] a)
    {
        try { if (!Native.SetProcessDpiAwarenessContext(new IntPtr(-4))) Native.SetProcessDPIAware(); } catch (EntryPointNotFoundException) { Native.SetProcessDPIAware(); }
        Application.EnableVisualStyles();
        string outDir = null, clip = null, exe = null;
        for (int i = 0; i + 1 < a.Length; i++) { if (a[i] == "--auto") outDir = a[i + 1]; if (a[i] == "--clip") clip = a[i + 1]; if (a[i] == "--exe") exe = a[i + 1]; }
        if (outDir != null) return AutoTest.Run(Path.GetFullPath(outDir), clip, exe);
        Application.Run(new Sidebar(true));
        return 0;
    }
}
