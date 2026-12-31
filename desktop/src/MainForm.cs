using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

/// <summary>侧栏窗口。界面是网页，这里负责播放器、文件、窗口和存储。</summary>
class MainForm : Form
{
    const string Host = "video-vocab.local", Origin = "https://" + Host + "/";
    static readonly string[] DictionaryHosts = { "dictionary.cambridge.org", "www.collinsdictionary.com" };

    readonly string root, data;
    readonly Store store;
    readonly Pot pot = new Pot();
    readonly Overlay words = new Overlay(false), caption = new Overlay(true);
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 100 };
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 100 };
    readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill };
    CoreWebView2Environment environment;
    Form book; WebView2 bookWeb;
    string movie; int generation; bool ready;
    List<Overlay.Line> wordLines = new List<Overlay.Line>(), captionLines = new List<Overlay.Line>();

    public MainForm(string root, string data)
    {
        this.root = root; this.data = data;
        store = new Store(data);
        Text = "Video Vocab"; Icon = LoadIcon(); BackColor = Color.FromArgb(11, 11, 11);
        MinimumSize = new Size(300, 400);
        var area = Screen.PrimaryScreen.WorkingArea;
        StartPosition = FormStartPosition.Manual;
        Bounds = new Rectangle(area.Right - area.Width / 4, area.Top, area.Width / 4, area.Height);
        Controls.Add(web);
        timer.Tick += delegate { Tick(); };
        Load += async delegate { await Guard(StartWeb); };
        FormClosed += delegate { timer.Stop(); words.Dispose(); caption.Dispose(); };
    }
    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        DarkTitle(this);
        // 0x4000：按住不放时只算一次
        if (!Native.RegisterHotKey(Handle, 1, 1 | 2 | 0x4000, (uint)Keys.B)) Program.Log("快捷键 Ctrl+Alt+B 被占用");
    }
    static void DarkTitle(Form f) { int on = 1; Native.DwmSetWindowAttribute(f.Handle, 20, ref on, 4); }
    Icon LoadIcon()
    {
        using (var b = new Bitmap(Path.Combine(root, @"extension\icons\48.png"))) return Icon.FromHandle(b.GetHicon());
    }
    async Task Guard(Func<Task> work)
    {
        try { await work(); }
        catch (Exception e) { Program.Log(e.ToString()); MessageBox.Show(this, e.Message, "Video Vocab", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
    }

    // ---------- 网页 ----------

    async Task StartWeb()
    {
        // 被全屏的 PotPlayer 完全盖住时也要继续工作，否则叠加提示会停
        var options = new CoreWebView2EnvironmentOptions("--disable-features=CalculateNativeWinOcclusion --disable-background-timer-throttling");
        environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(data, "webview"), options);
        await Prepare(web);
        web.CoreWebView2.WebMessageReceived += OnMessage;
        web.CoreWebView2.Navigate(Origin + "desktop/web/sidebar.html");
        timer.Start();
    }
    async Task Prepare(WebView2 view)
    {
        await view.EnsureCoreWebView2Async(environment);
        var core = view.CoreWebView2;
        core.SetVirtualHostNameToFolderMapping(Host, root, CoreWebView2HostResourceAccessKind.DenyCors);
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        // 窗口里只显示自己的页面，外部网址交给默认浏览器
        core.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e) { if (!e.Uri.StartsWith(Origin)) { e.Cancel = true; OpenOutside(e.Uri); } };
        core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; OpenOutside(e.Uri); };
    }
    static void OpenOutside(string address)
    {
        Uri u;
        if (Uri.TryCreate(address, UriKind.Absolute, out u) && (u.Scheme == "https" || u.Scheme == "http")) Process.Start(u.AbsoluteUri);
    }
    async Task OpenBook(bool settings)
    {
        string page = Origin + "extension/pages/wordbook.html" + (settings ? "#settings" : "");
        if (book != null)
        {
            if (bookWeb.CoreWebView2 != null) bookWeb.CoreWebView2.Navigate(page);
            if (book.WindowState == FormWindowState.Minimized) book.WindowState = FormWindowState.Normal;
            book.Activate(); return;
        }
        var area = Screen.FromControl(this).WorkingArea;
        bookWeb = new WebView2 { Dock = DockStyle.Fill };
        book = new Form { Text = "Video Vocab 生词表", Icon = Icon, BackColor = BackColor, StartPosition = FormStartPosition.Manual };
        book.Bounds = new Rectangle(area.X + area.Width / 8, area.Y + area.Height / 12, area.Width * 5 / 8, area.Height * 5 / 6);
        book.Controls.Add(bookWeb);
        book.FormClosed += delegate { bookWeb.Dispose(); book = null; bookWeb = null; };
        DarkTitle(book); book.Show();
        var view = bookWeb;
        await Prepare(view);
        await view.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(File.ReadAllText(Path.Combine(root, @"desktop\web\shim.js")));
        view.CoreWebView2.Navigate(page);
    }

    void Send(object message) { if (ready) web.CoreWebView2.PostWebMessageAsJson(json.Serialize(message)); }

    async void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!e.Source.StartsWith(Origin)) return;
        await Guard(async delegate { await Handle_((Dictionary<string, object>)json.DeserializeObject(e.WebMessageAsJson), e.AdditionalObjects); });
    }
    async Task Handle_(Dictionary<string, object> m, IReadOnlyList<object> attached)
    {
        switch ((string)m["type"])
        {
            case "ready":
                ready = true; movie = null;
                string saved = store.Load(delegate(string t) { try { return json.DeserializeObject(t) is IDictionary; } catch (ArgumentException) { return false; } });
                Send(new { type = "store", data = saved });
                break;
            case "save": store.Save((string)m["data"]); break;
            case "seek": pot.Seek(Convert.ToInt64(m["ms"])); break;
            case "play": pot.Play(); break;
            case "pause": pot.Pause(); break;
            case "book": await OpenBook((bool)m["settings"]); break;
            case "track": await ReadTrack(Convert.ToInt32(m["number"])); break;
            case "chooseSubtitle": ChooseSubtitle(); break;
            case "loadSubtitle": SendSubtitle((string)m["path"]); break;
            case "dropped":
                var file = attached.OfType<CoreWebView2File>().FirstOrDefault(f => SubtitleFiles.IsSubtitle(f.Path));
                if (file != null) SendSubtitle(file.Path);
                break;
            case "toggleNativeSubtitle": pot.ToggleSubtitle(); break;
            case "overlay":
                wordLines = Lines(m["words"]); captionLines = Lines(m["caption"]); Draw();
                break;
            case "fetch": await Fetch(Convert.ToInt32(m["id"]), (string)m["url"], (string)m["agent"]); break;
            case "log": Program.Log("页面：" + m["text"]); break;
        }
    }

    // ---------- 播放器 ----------

    void Tick()
    {
        pot.Poll();
        Draw();
        if (!ready) return;
        Rectangle screen;
        Send(new { type = "state", connected = pot.Connected, position = pot.Position, status = pot.Status, total = pot.Total, fullscreen = pot.Fullscreen(out screen) });
        if (pot.File == movie) return;
        movie = pot.File;
        LoadMovie();
    }
    async void LoadMovie()
    {
        int g = ++generation; string path = movie;
        Send(new { type = "movie", path = path, title = path == null ? "" : TitleOf(path) });
        if (string.IsNullOrEmpty(path)) return;
        try
        {
            var found = await Task.Run(delegate { return Scan(path); });
            if (g != generation) return;
            Send(new { type = "subtitles", files = found.Item1, tracks = found.Item2 });
        }
        catch (Exception e) { Program.Log(e.ToString()); if (g == generation) Send(new { type = "subtitles", files = new object[0], tracks = new object[0], error = e.Message }); }
    }
    static string TitleOf(string path) { try { return Path.GetFileNameWithoutExtension(path); } catch (ArgumentException) { return path; } }
    static Tuple<object[], object[]> Scan(string path)
    {
        if (!File.Exists(path)) return Tuple.Create(new object[0], new object[0]); // 网络流之类
        var files = SubtitleFiles.Find(path).Select(f => (object)new { name = Path.GetFileName(f), path = f, text = SubtitleFiles.Read(f) }).ToArray();
        var tracks = new object[0];
        if (new[] { ".mkv", ".webm", ".mks" }.Contains(Path.GetExtension(path).ToLowerInvariant()))
            try { tracks = Mkv.ReadTracks(path).Select(t => (object)new { number = t.Number, codec = t.Codec, language = t.Language, name = t.Name, text = t.IsText }).ToArray(); }
            catch (Exception e) { Program.Log("读 MKV 轨道失败：" + e.Message); }
        return Tuple.Create(files, tracks);
    }
    async Task ReadTrack(int number)
    {
        int g = generation; string path = movie;
        try
        {
            var w = Stopwatch.StartNew();
            var cues = await Task.Run(delegate
            {
                return Mkv.ReadCues(path, number, delegate(int p) { BeginInvoke((Action)delegate { if (g == generation) Send(new { type = "progress", number = number, percent = p }); }); }, delegate { return g != generation || IsDisposed; });
            });
            Program.Log("读内封字幕 " + cues.Count + " 条，" + w.ElapsedMilliseconds + " ms");
            if (g == generation) Send(new { type = "track", number = number, cues = cues.Select(c => new object[] { c.Start, c.End, c.Text }).ToArray() });
        }
        catch (OperationCanceledException) { }
        catch (Exception e) { Program.Log(e.ToString()); if (g == generation) Send(new { type = "track", number = number, error = e.Message }); }
    }
    void ChooseSubtitle()
    {
        using (var d = new OpenFileDialog { Title = "选择英文字幕", Filter = "字幕文件|*.srt;*.ass;*.ssa;*.vtt" })
        {
            try { if (movie != null) d.InitialDirectory = Path.GetDirectoryName(movie); } catch (ArgumentException) { }
            if (d.ShowDialog(this) == DialogResult.OK) SendSubtitle(d.FileName);
        }
    }
    void SendSubtitle(string path)
    {
        if (!SubtitleFiles.IsSubtitle(path) || !File.Exists(path)) { Send(new { type = "chosen", error = "文件不在了" }); return; }
        Send(new { type = "chosen", name = Path.GetFileName(path), path = path, text = SubtitleFiles.Read(path) });
    }

    // ---------- 全屏时的叠加提示 ----------

    static List<Overlay.Line> Lines(object value)
    {
        return ((IEnumerable)value).Cast<Dictionary<string, object>>().Select(l => new Overlay.Line
        {
            Text = (string)l["text"], Size = Convert.ToSingle(l["size"]), Gap = Convert.ToSingle(l["gap"]), Color = ColorTranslator.FromHtml((string)l["color"])
        }).ToList();
    }
    void Draw()
    {
        Rectangle screen;
        if (!pot.Fullscreen(out screen)) { words.Clear(); caption.Clear(); return; }
        words.Render(screen, wordLines); caption.Render(screen, captionLines);
        words.KeepAbove(pot.Window); caption.KeepAbove(pot.Window);
    }
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x312) { Send(new { type = "toggleHints" }); return; }
        base.WndProc(ref m);
    }

    // ---------- 在线词典 ----------

    async Task Fetch(int id, string address, string agent)
    {
        var u = new Uri(address);
        if (u.Scheme != "https" || !DictionaryHosts.Contains(u.Host)) throw new InvalidOperationException("不允许读取这个网址");
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(u);
            request.UserAgent = agent; request.Accept = "text/html"; request.Timeout = 15000;
            request.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
            HttpWebResponse response;
            var pending = request.GetResponseAsync();
            if (await Task.WhenAny(pending, Task.Delay(15000)) != pending) { request.Abort(); throw new WebException("超时"); }
            try { response = (HttpWebResponse)await pending; }
            catch (WebException e) { if (e.Response == null) throw; response = (HttpWebResponse)e.Response; }
            using (response)
            using (var reader = new StreamReader(response.GetResponseStream(), System.Text.Encoding.UTF8))
                Send(new { type = "fetched", id = id, url = response.ResponseUri.AbsoluteUri, status = (int)response.StatusCode, text = await reader.ReadToEndAsync() });
        }
        catch (Exception e) { Program.Log("词典：" + e.Message); Send(new { type = "fetched", id = id, error = e.Message }); }
    }
}
