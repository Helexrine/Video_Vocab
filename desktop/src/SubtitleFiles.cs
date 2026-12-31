using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

/// <summary>找影片旁边的字幕文件，并按正确的编码读出来。选哪一份由页面决定。</summary>
static class SubtitleFiles
{
    static readonly string[] Extensions = { ".srt", ".ass", ".ssa", ".vtt" };
    static readonly string[] Videos = { ".mkv", ".mp4", ".avi", ".mov", ".m4v", ".ts", ".m2ts", ".webm", ".wmv", ".flv" };
    static readonly string[] Folders = { "subs", "sub", "subtitles", "subtitle", "字幕" };
    const int MaxFiles = 20, MaxBytes = 8 << 20;

    public static bool IsSubtitle(string path) { return Extensions.Contains(Path.GetExtension(path).ToLowerInvariant()); }

    public static List<string> Find(string movie)
    {
        var found = new List<string>();
        string folder = Path.GetDirectoryName(movie), name = Path.GetFileNameWithoutExtension(movie);
        if (string.IsNullOrEmpty(folder) || !Directory.Exists(folder)) return found;
        // 文件夹里只有这一部影片时，字幕不同名也算它的
        bool only = Directory.EnumerateFiles(folder).Count(f => Videos.Contains(Path.GetExtension(f).ToLowerInvariant())) == 1;
        Add(found, folder, name, only);
        foreach (var d in Directory.EnumerateDirectories(folder))
        {
            string n = Path.GetFileName(d);
            if (!Folders.Contains(n.ToLowerInvariant())) continue;
            Add(found, d, name, only);
            string own = Path.Combine(d, name); // 有的剧集是 Subs\每集一个文件夹
            if (Directory.Exists(own)) Add(found, own, name, true);
        }
        return found.Take(MaxFiles).ToList();
    }
    static void Add(List<string> found, string folder, string movie, bool any)
    {
        foreach (var f in Directory.EnumerateFiles(folder).OrderBy(x => x, StringComparer.OrdinalIgnoreCase))
        {
            if (!Extensions.Contains(Path.GetExtension(f).ToLowerInvariant())) continue;
            string n = Path.GetFileNameWithoutExtension(f);
            // Movie.1 不能配上 Movie.10，所以前缀后面必须是分隔符
            bool same = n.StartsWith(movie, StringComparison.OrdinalIgnoreCase) && (n.Length == movie.Length || !char.IsLetterOrDigit(n[movie.Length]));
            if ((any || same) && new FileInfo(f).Length <= MaxBytes) found.Add(f);
        }
    }

    public static string Read(string path) { return Decode(File.ReadAllBytes(path)); }

    public static string Decode(byte[] b)
    {
        if (b.Length > 2 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF) return Encoding.UTF8.GetString(b, 3, b.Length - 3);
        if (b.Length > 1 && b[0] == 0xFF && b[1] == 0xFE) return Encoding.Unicode.GetString(b, 2, b.Length - 2);
        if (b.Length > 1 && b[0] == 0xFE && b[1] == 0xFF) return Encoding.BigEndianUnicode.GetString(b, 2, b.Length - 2);
        try { return new UTF8Encoding(false, true).GetString(b); } catch (DecoderFallbackException) { }
        // 高位字节多的是中文字幕，零星几个的是带重音符号的西文
        int high = b.Count(x => x >= 0x80);
        return Encoding.GetEncoding(high * 20 > b.Length ? 54936 : 1252).GetString(b);
    }
}
