using System;
using System.IO;
using System.Text;

/// <summary>生词表和设置，存成一个 JSON 文件。先写临时文件再替换，中途断电也不会丢，上一份留作 .bak。</summary>
class Store
{
    readonly string file;
    public Store(string folder) { Directory.CreateDirectory(folder); file = Path.Combine(folder, "video-vocab.json"); }

    /// <summary>valid 检查内容是否完整；主文件坏了就用上一份。都没有时返回 null。</summary>
    public string Load(Func<string, bool> valid)
    {
        foreach (var f in new[] { file, file + ".bak" })
            if (File.Exists(f))
            {
                string text = File.ReadAllText(f, Encoding.UTF8);
                if (valid(text)) return text;
                File.Copy(f, f + ".broken", true); // 留着，以后还能手工找回
            }
        return null;
    }
    public void Save(string json)
    {
        string temp = file + ".tmp";
        using (var s = new FileStream(temp, FileMode.Create, FileAccess.Write))
        {
            var b = new UTF8Encoding(false).GetBytes(json);
            s.Write(b, 0, b.Length); s.Flush(true);
        }
        if (File.Exists(file)) File.Replace(temp, file, file + ".bak");
        else File.Move(temp, file);
    }
}
