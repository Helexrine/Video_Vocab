using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

/// <summary>通过 PotPlayer SDK 的窗口消息读取和控制播放。</summary>
class Pot : NativeWindow
{
    const int GetTotal = 0x5002, GetTime = 0x5004, SetTime = 0x5005, GetStatus = 0x5006, SetStatus = 0x5007, GetFile = 0x6020;
    public const int Paused = 1, Playing = 2; // 其他值是停止

    IntPtr player;
    int fileAge;
    long retryAt;
    readonly PlayClock clock = new PlayClock();

    public bool Connected { get; private set; }
    public int Status { get; private set; }
    public int Total { get; private set; }
    public string File { get; private set; }
    public long Position { get { return clock.Now; } }
    public IntPtr Window { get { return player; } }

    public Pot() { CreateHandle(new CreateParams()); }

    public void Poll()
    {
        if (player == IntPtr.Zero || !Native.IsWindow(player)) { Drop(); player = Find(); if (player == IntPtr.Zero) return; }
        // 没有回应时隔一秒再问，免得侧栏跟着卡
        if (clock.Elapsed < retryAt) return;
        int status, time, total;
        if (!Send(GetStatus, 0, out status) || !Send(GetTime, 0, out time) || !Send(GetTotal, 0, out total)) { Drop(); retryAt = clock.Elapsed + 1000; return; }
        Connected = true; Status = status; Total = total;
        clock.Update(time, status == Playing);
        if (fileAge++ % 10 == 0) { int unused; Send(GetFile, Handle.ToInt64(), out unused); } // 结果通过 WM_COPYDATA 送回
    }
    void Drop() { Connected = false; File = null; Status = 0; fileAge = 0; }

    static IntPtr Find()
    {
        IntPtr best = IntPtr.Zero; long area = -1;
        Native.EnumWindows(delegate(IntPtr h, IntPtr l)
        {
            string c = Native.ClassOf(h);
            if ((c == "PotPlayer64" || c == "PotPlayer") && Native.IsWindowVisible(h))
            {
                var r = Native.RectOf(h); long a = (long)r.Width * r.Height;
                if (a > area) { area = a; best = h; }
            }
            return true;
        }, IntPtr.Zero);
        return best;
    }

    bool Send(int command, long value, out int result)
    {
        IntPtr r;
        bool ok = Native.SendMessageTimeout(player, 0x400, new IntPtr(command), new IntPtr(value), 2, 300, out r) != IntPtr.Zero;
        result = unchecked((int)r.ToInt64());
        return ok;
    }
    void Command(int command, long value) { int unused; if (Connected) Send(command, value, out unused); }
    public void Seek(long ms) { Command(SetTime, Math.Max(0, Math.Min(ms, Total))); }
    public void Play() { Command(SetStatus, 2); }
    public void Pause() { Command(SetStatus, 1); }

    /// <summary>开关 PotPlayer 自己的字幕。SDK 没有这一项，用的是菜单命令 10126。</summary>
    public void ToggleSubtitle()
    {
        IntPtr unused;
        if (Connected) Native.SendMessageTimeout(player, 0x111, new IntPtr(10126), IntPtr.Zero, 2, 300, out unused);
    }

    /// <summary>PotPlayer 自己的全屏：窗口盖满整个显示器，而且正在最前面。</summary>
    public bool Fullscreen(out Rectangle screen)
    {
        screen = Rectangle.Empty;
        if (!Connected || Native.IsIconic(player) || Native.GetForegroundWindow() != player) return false;
        screen = Screen.FromHandle(player).Bounds;
        return Native.RectOf(player).Contains(screen);
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x4A)
        {
            var c = (Native.COPYDATA)Marshal.PtrToStructure(m.LParam, typeof(Native.COPYDATA));
            if (c.Kind.ToInt64() == GetFile && c.Size >= 0 && c.Size < 65536)
            {
                var b = new byte[c.Size];
                if (c.Size > 0) Marshal.Copy(c.Data, b, 0, b.Length);
                File = Encoding.UTF8.GetString(b).TrimEnd('\0');
            }
            m.Result = new IntPtr(1);
            return;
        }
        base.WndProc(ref m);
    }
}

/// <summary>PotPlayer 大约每 500 ms 才更新一次时间，中间按系统时钟推算。</summary>
class PlayClock
{
    int raw = -1; long at; bool playing;
    readonly Stopwatch watch = Stopwatch.StartNew();
    public long Elapsed { get { return watch.ElapsedMilliseconds; } }
    public void Update(int time, bool isPlaying)
    {
        if (time == raw && isPlaying == playing) return;
        raw = time; at = Elapsed; playing = isPlaying;
    }
    // 1.5 秒没有新时间就停下，避免缓冲时越跑越远
    public long Now { get { return Math.Max(0, playing ? raw + Math.Min(1500, Elapsed - at) : raw); } }
}
