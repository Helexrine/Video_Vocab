using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Text;

/// <summary>从 MKV / WebM 里读文字字幕。只读需要的部分，视频和音频数据全部跳过。</summary>
class Mkv
{
    public class Track
    {
        public int Number;
        public string Codec = "", Language = "eng", Name = ""; // 规范规定没写语言时就是 eng
        public bool IsText { get { return Codec.StartsWith("S_TEXT/"); } }
        internal int Compression = -1; internal byte[] Prefix = new byte[0];
    }
    public class Cue { public long Start, End; public string Text; }

    const long Segment = 0x18538067, SeekHead = 0x114D9B74, Info = 0x1549A966, Scale = 0x2AD7B1, Tracks = 0x1654AE6B, Entry = 0xAE,
        Cluster = 0x1F43B675, Timecode = 0xE7, Group = 0xA0, Block = 0xA1, Duration = 0x9B, SimpleBlock = 0xA3;

    readonly BinaryReader r; readonly Stream s; readonly long end;
    long scale = 1000000;
    public readonly List<Track> Subtitles = new List<Track>();

    Mkv(Stream stream) { s = stream; r = new BinaryReader(s); end = s.Length; }

    long Id()
    {
        int b = r.ReadByte(), n = 1;
        for (int m = 0x80; n <= 4 && (b & m) == 0; m >>= 1) n++;
        if (n > 4) throw new InvalidDataException("bad id");
        long v = b;
        for (int i = 1; i < n; i++) v = v << 8 | r.ReadByte();
        return v;
    }
    /// <summary>返回 -1 表示长度未知。</summary>
    static long VInt(Func<byte> next, out int length)
    {
        int b = next(), n = 1, m = 0x80;
        for (; n <= 8 && (b & m) == 0; m >>= 1) n++;
        if (n > 8) throw new InvalidDataException("bad size");
        long v = b & (m - 1); bool all = v == m - 1;
        for (int i = 1; i < n; i++) { int x = next(); all &= x == 0xFF; v = v << 8 | (uint)x; }
        length = n;
        return all ? -1 : v;
    }
    long Size() { int n; return VInt(r.ReadByte, out n); }
    long UInt(long size) { long v = 0; for (long i = 0; i < size; i++) v = v << 8 | r.ReadByte(); return v; }
    byte[] Bytes(long size) { if (size < 0 || size > 16 << 20 || s.Position + size > end) throw new InvalidDataException("bad length"); return r.ReadBytes((int)size); }
    string Str(long size) { return Encoding.UTF8.GetString(Bytes(size)).TrimEnd('\0'); }

    /// <summary>逐个访问子元素。visit 返回 false 就停。长度未知的 Cluster 遇到下一个同级元素结束。</summary>
    void Children(long limit, bool inCluster, Func<long, long, long, bool> visit)
    {
        while (s.Position < limit - 1)
        {
            long at = s.Position, id = Id(), size = Size(), start = s.Position;
            if (inCluster && (id == Cluster || id == 0x1C53BB6B || id == SeekHead || id == Tracks || id == 0x1254C367)) { s.Position = at; return; }
            long stop = size < 0 ? limit : Math.Min(limit, start + size);
            if (!visit(id, size, stop)) return;
            if (size >= 0) s.Position = stop;
        }
    }

    static Mkv Open(string path, out Stream stream)
    {
        // 跳读为主，缓冲区小一点更快
        stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 4096, FileOptions.RandomAccess);
        return new Mkv(stream);
    }
    public static List<Track> ReadTracks(string path)
    {
        Stream f; var m = Open(path, out f);
        using (f) { m.Walk(null, null, null); return m.Subtitles; }
    }
    public static List<Cue> ReadCues(string path, int track, Action<int> progress, Func<bool> cancelled)
    {
        Stream f; var m = Open(path, out f); var cues = new List<Cue>();
        using (f)
        {
            Track target = null;
            m.Walk(delegate(long clusterStop, bool unknown)
            {
                if (target == null) target = m.Subtitles.Find(delegate(Track t) { return t.Number == track; });
                if (target == null) throw new InvalidDataException("no such track");
                m.ReadCluster(clusterStop, unknown, target, cues);
            }, progress, cancelled);
        }
        cues.Sort(delegate(Cue a, Cue b) { return a.Start.CompareTo(b.Start); });
        // 没写时长的，显示到下一条出现为止
        for (int i = 0; i < cues.Count; i++)
            if (cues[i].End < 0) cues[i].End = i + 1 < cues.Count ? Math.Min(cues[i + 1].Start, cues[i].Start + 5000) : cues[i].Start + 5000;
        return cues;
    }

    void Walk(Action<long, bool> cluster, Action<int> progress, Func<bool> cancelled)
    {
        int last = -1;
        Children(end, false, delegate(long id, long size, long stop)
        {
            if (id != Segment) return true;
            Children(stop, false, delegate(long id2, long size2, long stop2)
            {
                if (cancelled != null && cancelled()) throw new OperationCanceledException();
                if (id2 == Info) Children(stop2, false, delegate(long i, long z, long e) { if (i == Scale) scale = UInt(z); return true; });
                else if (id2 == Tracks) { Children(stop2, false, delegate(long i, long z, long e) { if (i == Entry) ReadTrack(e); return true; }); if (cluster == null) return false; }
                else if (id2 == Cluster)
                {
                    if (cluster == null) return false;
                    cluster(stop2, size2 < 0);
                    int p = (int)(s.Position * 100 / end);
                    if (progress != null && p != last) progress(last = p);
                }
                return true;
            });
            return false;
        });
    }

    void ReadTrack(long stop)
    {
        var t = new Track(); long type = 0; string ietf = null;
        Children(stop, false, delegate(long id, long size, long e)
        {
            if (id == 0xD7) t.Number = (int)UInt(size);
            else if (id == 0x83) type = UInt(size);
            else if (id == 0x86) t.Codec = Str(size);
            else if (id == 0x22B59C) t.Language = Str(size);
            else if (id == 0x22B59D) ietf = Str(size);
            else if (id == 0x536E) t.Name = Str(size);
            else if (id == 0x6D80) Children(e, false, delegate(long a, long b, long c) // ContentEncodings
            {
                if (a == 0x6240) Children(c, false, delegate(long a2, long b2, long c2)
                {
                    if (a2 == 0x5034)
                    {
                        t.Compression = 0;
                        Children(c2, false, delegate(long a3, long b3, long c3)
                        {
                            if (a3 == 0x4254) t.Compression = (int)UInt(b3); else if (a3 == 0x4255) t.Prefix = Bytes(b3);
                            return true;
                        });
                    }
                    return true;
                });
                return true;
            });
            return true;
        });
        if (ietf != null) t.Language = ietf;
        if (type == 0x11) Subtitles.Add(t);
    }

    void ReadCluster(long stop, bool unknown, Track track, List<Cue> cues)
    {
        long time = 0;
        Children(stop, unknown, delegate(long id, long size, long e)
        {
            if (id == Timecode) time = UInt(size);
            else if (id == SimpleBlock) ReadBlock(size, time, -1, track, cues);
            else if (id == Group)
            {
                Cue cue = null; long duration = -1;
                Children(e, false, delegate(long i, long z, long e2)
                {
                    if (i == Block) { cue = ReadBlock(z, time, -1, track, cues); if (cue == null) return false; }
                    else if (i == Duration) duration = UInt(z);
                    return true;
                });
                if (cue != null && duration >= 0) cue.End = cue.Start + duration * scale / 1000000;
            }
            return true;
        });
    }
    Cue ReadBlock(long size, long cluster, long duration, Track track, List<Cue> cues)
    {
        int n; long number = VInt(r.ReadByte, out n);
        if (number != track.Number) return null;
        short relative = (short)(r.ReadByte() << 8 | r.ReadByte()); r.ReadByte();
        byte[] data = Bytes(size - n - 3);
        if (track.Compression == 0)
            using (var z = new DeflateStream(new MemoryStream(data, 2, data.Length - 2), CompressionMode.Decompress)) // 前两个字节是 zlib 头
            using (var o = new MemoryStream()) { z.CopyTo(o); data = o.ToArray(); }
        else if (track.Compression == 3)
        {
            var joined = new byte[track.Prefix.Length + data.Length];
            track.Prefix.CopyTo(joined, 0); data.CopyTo(joined, track.Prefix.Length); data = joined;
        }
        else if (track.Compression > 0) throw new NotSupportedException("字幕的压缩方式不支持");
        var cue = new Cue { Start = (cluster + relative) * scale / 1000000, End = -1, Text = Encoding.UTF8.GetString(data).TrimEnd('\0') };
        cues.Add(cue);
        return cue;
    }
}
