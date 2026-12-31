using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Linq;
using System.Windows.Forms;

/// <summary>PotPlayer 全屏时叠在画面上的文字。没有背景，鼠标会穿过去，不影响操作播放器。</summary>
class Overlay : Form
{
    public struct Line { public string Text; public float Size; public Color Color; public float Gap; }

    string shown = "";
    readonly bool center;
    /// <param name="center">true：画面下方居中的字幕；false：右上角的生词</param>
    public Overlay(bool center)
    {
        this.center = center;
        FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; StartPosition = FormStartPosition.Manual;
    }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams
    {
        get { var p = base.CreateParams; p.ExStyle |= 0x80000 | 0x20 | 0x08000000 | 0x80 | 8; return p; } // 分层、穿透、不激活、不进任务切换、置顶
    }

    public void Clear() { if (Visible) Hide(); shown = ""; }

    /// <summary>PotPlayer 全屏时也是置顶窗口，暂停等操作会把它重新提到最前。被它盖住时再提回来。</summary>
    public void KeepAbove(IntPtr player)
    {
        if (!Visible) return;
        for (IntPtr h = Native.GetWindow(Handle, 3); h != IntPtr.Zero; h = Native.GetWindow(h, 3)) // 3：上面一个窗口
            if (h == player) { Raise(); return; }
    }
    void Raise() { Native.SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0, 0x13); }

    public void Render(Rectangle screen, List<Line> lines)
    {
        if (lines.Count == 0) { Clear(); return; }
        string key = screen + string.Join("\n", lines.Select(l => l.Text + l.Color.ToArgb()));
        if (key == shown) return;
        shown = key;
        int width = screen.Width * (center ? 80 : 30) / 100;
        float unit = screen.Height / 100f;
        using (var format = new StringFormat(StringFormat.GenericTypographic) { Alignment = center ? StringAlignment.Center : StringAlignment.Far })
        using (var probe = new Bitmap(1, 1))
        using (var measure = Graphics.FromImage(probe))
        {
            float pad = unit, y = pad;
            var tops = new List<float>();
            foreach (var l in lines)
            {
                y += l.Gap * unit; tops.Add(y);
                using (var f = FontOf(l, unit)) y += measure.MeasureString(l.Text, f, (int)(width - 2 * pad), format).Height;
            }
            int height = Math.Min(screen.Height * 7 / 10, (int)(y + pad));
            using (var bitmap = new Bitmap(width, height, PixelFormat.Format32bppPArgb))
            {
                using (var g = Graphics.FromImage(bitmap))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    for (int i = 0; i < lines.Count; i++)
                        using (var f = FontOf(lines[i], unit))
                        using (var path = new GraphicsPath())
                        using (var outline = new Pen(Color.Black, Math.Max(2, lines[i].Size * unit * 0.14f)) { LineJoin = LineJoin.Round })
                        using (var fill = new SolidBrush(lines[i].Color))
                        {
                            path.AddString(lines[i].Text, f.FontFamily, (int)f.Style, f.Size, new RectangleF(pad, tops[i], width - 2 * pad, height), format);
                            g.DrawPath(outline, path); g.FillPath(fill, path);
                        }
                }
                int x = center ? screen.X + (screen.Width - width) / 2 : screen.Right - width - (int)(1.5 * unit);
                int top = center ? screen.Bottom - height - (int)(9 * unit) : screen.Y + (int)(6 * unit);
                if (!Visible) Show();
                Present(bitmap, x, top);
            }
        }
    }
    static Font FontOf(Line l, float unit) { return new Font("Microsoft YaHei", l.Size * unit, FontStyle.Regular, GraphicsUnit.Pixel); }

    void Present(Bitmap bitmap, int x, int y)
    {
        IntPtr screen = Native.GetDC(IntPtr.Zero), memory = Native.CreateCompatibleDC(screen), handle = IntPtr.Zero, old = IntPtr.Zero;
        try
        {
            handle = bitmap.GetHbitmap(Color.FromArgb(0)); old = Native.SelectObject(memory, handle);
            var pos = new Native.POINT(x, y); var size = new Native.SIZE(bitmap.Width, bitmap.Height); var from = new Native.POINT(0, 0);
            var blend = new Native.BLEND { Alpha = 255, Format = 1 };
            Native.UpdateLayeredWindow(Handle, screen, ref pos, ref size, memory, ref from, 0, ref blend, 2);
            Raise();
        }
        finally
        {
            if (handle != IntPtr.Zero) { Native.SelectObject(memory, old); Native.DeleteObject(handle); }
            Native.DeleteDC(memory); Native.ReleaseDC(IntPtr.Zero, screen);
        }
    }
}
