using System;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.Versioning;
using System.Threading;
using System.Windows.Forms;

[assembly: TargetFramework(".NETFramework,Version=v4.8")]
[assembly: AssemblyTitle("Video Vocab")]

static class Program
{
    static string log;
    public static void Log(string text)
    {
        try { File.AppendAllText(log, DateTime.Now.ToString("MM-dd HH:mm:ss.fff ") + text + "\r\n"); } catch (IOException) { }
    }

    /// <summary>参数：仓库文件夹、数据文件夹。由 VideoVocab.cmd 传入。</summary>
    [STAThread]
    static void Main(string[] args)
    {
        string root = Path.GetFullPath(args[0]), data = Path.GetFullPath(args[1]);
        Directory.CreateDirectory(data);
        log = Path.Combine(data, "log.txt");
        if (File.Exists(log) && new FileInfo(log).Length > 1 << 20) File.Delete(log);
        bool first;
        using (new Mutex(true, "VideoVocabSidebar", out first))
        {
            if (!first) { MessageBox.Show("侧栏已经打开了。", "Video Vocab"); return; }
            Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e) { Log(e.Exception.ToString()); };
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm(root, data));
        }
    }
}
