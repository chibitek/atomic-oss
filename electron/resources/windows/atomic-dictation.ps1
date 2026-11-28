# Atomic Dictation for Windows: the helper side (docs/chibitek/dictation.md,
# "Windows"). Atomic's main process (electron/dictation-win.mjs) starts this
# script with powershell.exe -STA and talks to it over stdin and stdout, one
# JSON object per line. Nothing else can reach it: stdio belongs to Atomic.
#
# What it does, and only this:
#   - speech: Windows' own on-device recognizer (System.Speech, the desktop
#     dictation engine that ships with Windows). Audio never leaves the PC.
#   - typing: puts the words on the clipboard (marked so Windows clipboard
#     history and cloud clipboard skip them), presses Ctrl+V in the app in
#     front once the shortcut's own keys are up, then puts the old clipboard
#     back. A classic Win32 password box is refused.
#   - foreground: reports which program is in front (image name only, never
#     a window title) so Atomic can let the shortcut through in apps the
#     person switched off.
# The global shortcut itself is Electron's globalShortcut (RegisterHotKey)
# in Atomic's main process. Transcripts are never written to disk or logged.
#
# Usage: atomic-dictation.ps1            run until stdin closes or "quit"
#        atomic-dictation.ps1 -Check     print what this PC offers and exit
param([switch]$Check)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Web.Extensions

# C# 5 only: Windows PowerShell 5.1 compiles this with the .NET Framework
# compiler, which has no string interpolation or null-conditional operators.
Add-Type -ReferencedAssemblies System.Speech, System.Windows.Forms, System.Web.Extensions, System.Drawing -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Speech.Recognition;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace AtomicDictation
{
    public static class Helper
    {
        public const string Version = "1";
        static readonly object WriteLock = new object();
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        static readonly BlockingCollection<Dictionary<string, object>> Inbox = new BlockingCollection<Dictionary<string, object>>();
        static SpeechRecognitionEngine engine;
        static volatile string phase = "idle";
        static string lastForeground = "";
        static System.Threading.Timer foregroundTimer;

        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
        [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
        [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO info);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder name, int max);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr hWnd, int index);

        [StructLayout(LayoutKind.Sequential)]
        struct RECT { public int Left, Top, Right, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        struct GUITHREADINFO
        {
            public int cbSize;
            public int flags;
            public IntPtr hwndActive;
            public IntPtr hwndFocus;
            public IntPtr hwndCapture;
            public IntPtr hwndMenuOwner;
            public IntPtr hwndMoveSize;
            public IntPtr hwndCaret;
            public RECT rcCaret;
        }

        const int VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_MENU = 0x12, VK_LWIN = 0x5B, VK_RWIN = 0x5C, VK_V = 0x56;
        const uint KEYEVENTF_KEYUP = 0x0002;
        const int GWL_STYLE = -16;
        const int ES_PASSWORD = 0x0020;

        public static void Send(Dictionary<string, object> message)
        {
            string line = Json.Serialize(message);
            lock (WriteLock)
            {
                Console.Out.WriteLine(line);
                Console.Out.Flush();
            }
        }

        static Dictionary<string, object> Msg(string type)
        {
            Dictionary<string, object> m = new Dictionary<string, object>();
            m["type"] = type;
            return m;
        }

        static void Error(string code)
        {
            Dictionary<string, object> m = Msg("error");
            m["code"] = code;
            Send(m);
        }

        public static List<Dictionary<string, object>> Recognizers()
        {
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            try
            {
                foreach (RecognizerInfo info in SpeechRecognitionEngine.InstalledRecognizers())
                {
                    Dictionary<string, object> r = new Dictionary<string, object>();
                    r["culture"] = info.Culture.Name;
                    r["name"] = info.Name;
                    list.Add(r);
                }
            }
            catch (Exception) { }
            return list;
        }

        public static string CheckJson()
        {
            Dictionary<string, object> m = Msg("check");
            m["version"] = Version;
            m["recognizers"] = Recognizers();
            m["apartment"] = Thread.CurrentThread.GetApartmentState().ToString();
            return Json.Serialize(m);
        }

        static void Status()
        {
            Dictionary<string, object> m = Msg("status");
            m["phase"] = phase;
            Send(m);
        }

        // ── speech ─────────────────────────────────────────────────────
        static RecognizerInfo PickRecognizer(string wanted)
        {
            RecognizerInfo first = null, sameLanguage = null;
            string current = CultureInfo.CurrentUICulture.Name;
            foreach (RecognizerInfo info in SpeechRecognitionEngine.InstalledRecognizers())
            {
                if (first == null) first = info;
                string name = info.Culture.Name;
                if (!string.IsNullOrEmpty(wanted) && string.Equals(name, wanted, StringComparison.OrdinalIgnoreCase)) return info;
                if (sameLanguage == null && string.Equals(name, current, StringComparison.OrdinalIgnoreCase)) sameLanguage = info;
            }
            return sameLanguage ?? first;
        }

        static void StartTake(Dictionary<string, object> message)
        {
            if (phase != "idle") return;
            string culture = message.ContainsKey("culture") ? message["culture"] as string : null;
            RecognizerInfo info;
            try { info = PickRecognizer(culture); } catch (Exception) { info = null; }
            if (info == null) { Error("engine-missing"); return; }
            DisposeEngine(); // the last take's engine, finished by now
            try
            {
                engine = new SpeechRecognitionEngine(info);
                engine.LoadGrammar(new DictationGrammar());
                object words;
                if (message.TryGetValue("vocabulary", out words) && words is System.Collections.ArrayList)
                {
                    List<string> list = new List<string>();
                    foreach (object w in (System.Collections.ArrayList)words)
                    {
                        string s = w as string;
                        if (!string.IsNullOrEmpty(s) && s.Length <= 60 && list.Count < 200) list.Add(s);
                    }
                    if (list.Count > 0)
                    {
                        GrammarBuilder builder = new GrammarBuilder(new Choices(list.ToArray()));
                        builder.Culture = info.Culture;
                        engine.LoadGrammar(new Grammar(builder));
                    }
                }
            }
            catch (Exception) { DisposeEngine(); Error("engine-failed"); return; }
            try { engine.SetInputToDefaultAudioDevice(); }
            catch (Exception) { DisposeEngine(); Error("microphone-failed"); return; }

            engine.SpeechHypothesized += delegate (object sender, SpeechHypothesizedEventArgs e)
            {
                Dictionary<string, object> m = Msg("partial");
                m["text"] = e.Result.Text;
                Send(m);
            };
            engine.SpeechRecognized += delegate (object sender, SpeechRecognizedEventArgs e)
            {
                Dictionary<string, object> m = Msg("final");
                m["text"] = e.Result.Text;
                m["confidence"] = (double)e.Result.Confidence;
                Send(m);
            };
            engine.RecognizeCompleted += delegate (object sender, RecognizeCompletedEventArgs e)
            {
                phase = "idle";
                Dictionary<string, object> m = Msg("ended");
                m["cancelled"] = e.Cancelled;
                if (e.Error != null) m["code"] = "engine-failed";
                Send(m);
                Status();
            };
            try
            {
                engine.RecognizeAsync(RecognizeMode.Multiple);
                phase = "recording";
                Status();
            }
            catch (Exception) { DisposeEngine(); Error("microphone-failed"); }
        }

        static void StopTake(bool cancel)
        {
            if (engine == null || phase != "recording") return;
            phase = "finishing";
            Status();
            try
            {
                if (cancel) engine.RecognizeAsyncCancel();
                else engine.RecognizeAsyncStop();
            }
            catch (Exception) { phase = "idle"; Status(); }
        }

        static void DisposeEngine()
        {
            if (engine == null) return;
            try { engine.Dispose(); } catch (Exception) { }
            engine = null;
        }

        // ── typing ─────────────────────────────────────────────────────
        static bool FocusIsPassword()
        {
            GUITHREADINFO info = new GUITHREADINFO();
            info.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
            if (!GetGUIThreadInfo(0, ref info) || info.hwndFocus == IntPtr.Zero) return false;
            StringBuilder name = new StringBuilder(128);
            GetClassName(info.hwndFocus, name, name.Capacity);
            string cls = name.ToString().ToLowerInvariant();
            bool edit = cls == "edit" || cls.StartsWith("windowsforms10.edit") || cls.Contains("richedit");
            return edit && (GetWindowLong(info.hwndFocus, GWL_STYLE) & ES_PASSWORD) != 0;
        }

        static bool AnyModifierDown()
        {
            int[] keys = { VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN };
            foreach (int k in keys) if ((GetAsyncKeyState(k) & 0x8000) != 0) return true;
            return false;
        }

        static IDataObject Snapshot()
        {
            DataObject copy = new DataObject();
            bool any = false;
            try
            {
                if (Clipboard.ContainsText(TextDataFormat.UnicodeText)) { copy.SetText(Clipboard.GetText(TextDataFormat.UnicodeText), TextDataFormat.UnicodeText); any = true; }
                if (Clipboard.ContainsFileDropList()) { copy.SetFileDropList(Clipboard.GetFileDropList()); any = true; }
                if (Clipboard.ContainsImage()) { copy.SetImage(Clipboard.GetImage()); any = true; }
            }
            catch (Exception) { return null; }
            return any ? copy : null;
        }

        static DataObject Ours(string text)
        {
            DataObject data = new DataObject();
            data.SetText(text, TextDataFormat.UnicodeText);
            // Keep dictated words out of clipboard history and cloud clipboard
            // (Windows "Cloud Clipboard and Clipboard History Formats").
            data.SetData("ExcludeClipboardContentFromMonitorProcessing", new MemoryStream(new byte[] { 0, 0, 0, 0 }));
            data.SetData("CanIncludeInClipboardHistory", new MemoryStream(new byte[] { 0, 0, 0, 0 }));
            data.SetData("CanUploadToCloudClipboard", new MemoryStream(new byte[] { 0, 0, 0, 0 }));
            return data;
        }

        static bool TrySet(IDataObject data)
        {
            for (int i = 0; i < 10; i++)
            {
                try { Clipboard.SetDataObject(data, true); return true; }
                catch (ExternalException) { Thread.Sleep(30); }
            }
            return false;
        }

        static void Insert(Dictionary<string, object> message)
        {
            string id = message.ContainsKey("id") ? message["id"] as string : null;
            string text = message.ContainsKey("text") ? message["text"] as string : null;
            Dictionary<string, object> reply;
            if (string.IsNullOrEmpty(text)) return;
            if (FocusIsPassword())
            {
                reply = Msg("insertFailed"); reply["id"] = id; reply["code"] = "secure-field"; Send(reply);
                return;
            }
            // The shortcut's own keys must be up, or Ctrl+V becomes Ctrl+Shift+V.
            Stopwatch wait = Stopwatch.StartNew();
            while (AnyModifierDown() && wait.ElapsedMilliseconds < 1500) Thread.Sleep(15);
            IDataObject previous = Snapshot();
            if (!TrySet(Ours(text)))
            {
                reply = Msg("insertFailed"); reply["id"] = id; reply["code"] = "paste-failed"; Send(reply);
                return;
            }
            keybd_event((byte)VK_CONTROL, 0, 0, UIntPtr.Zero);
            keybd_event((byte)VK_V, 0, 0, UIntPtr.Zero);
            keybd_event((byte)VK_V, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            keybd_event((byte)VK_CONTROL, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
            // Give the app time to read the clipboard, then put the old one back
            // unless something else wrote to it meanwhile.
            Thread.Sleep(250);
            try
            {
                if (Clipboard.ContainsText(TextDataFormat.UnicodeText) && Clipboard.GetText(TextDataFormat.UnicodeText) == text)
                {
                    if (previous != null) TrySet(previous);
                    else Clipboard.Clear();
                }
            }
            catch (Exception) { }
            reply = Msg("inserted"); reply["id"] = id; Send(reply);
        }

        // ── foreground ─────────────────────────────────────────────────
        static void WatchForeground(object state)
        {
            try
            {
                IntPtr hwnd = GetForegroundWindow();
                if (hwnd == IntPtr.Zero) return;
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid == 0) return;
                Process process = Process.GetProcessById((int)pid);
                string image = (process.ProcessName + ".exe").ToLowerInvariant();
                if (image == lastForeground) return;
                lastForeground = image;
                string name = process.ProcessName;
                try
                {
                    string description = process.MainModule.FileVersionInfo.FileDescription;
                    if (!string.IsNullOrEmpty(description)) name = description;
                }
                catch (Exception) { }
                Dictionary<string, object> app = new Dictionary<string, object>();
                app["bundleId"] = image;
                app["name"] = name.Length > 80 ? name.Substring(0, 80) : name;
                Dictionary<string, object> m = Msg("foreground");
                m["app"] = app;
                Send(m);
            }
            catch (Exception) { }
        }

        // ── loop ───────────────────────────────────────────────────────
        static void ReadStdin()
        {
            try
            {
                string line;
                while ((line = Console.In.ReadLine()) != null)
                {
                    if (line.Length > 100000) continue;
                    Dictionary<string, object> message;
                    try { message = Json.Deserialize<Dictionary<string, object>>(line); }
                    catch (Exception) { continue; }
                    if (message != null && message.ContainsKey("type")) Inbox.Add(message);
                }
            }
            catch (Exception) { }
            Inbox.CompleteAdding();
        }

        public static void Run()
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.InputEncoding = new UTF8Encoding(false);
            Thread reader = new Thread(ReadStdin);
            reader.IsBackground = true;
            reader.Start();

            Dictionary<string, object> hello = Msg("hello");
            hello["version"] = Version;
            hello["recognizers"] = Recognizers();
            Send(hello);
            Status();
            foregroundTimer = new System.Threading.Timer(WatchForeground, null, 0, 300);

            // Commands run here, on the STA thread the clipboard needs.
            foreach (Dictionary<string, object> message in Inbox.GetConsumingEnumerable())
            {
                string type = message["type"] as string;
                if (type == "quit") break;
                try
                {
                    switch (type)
                    {
                        case "start": StartTake(message); break;
                        case "stop": StopTake(false); break;
                        case "cancel": StopTake(true); break;
                        case "insert": Insert(message); break;
                        case "ping": Send(Msg("pong")); break;
                    }
                }
                catch (Exception) { Error("helper-failed"); }
            }
            foregroundTimer.Dispose();
            DisposeEngine();
        }
    }
}
'@

if ($Check) {
  [AtomicDictation.Helper]::CheckJson()
  exit 0
}
[AtomicDictation.Helper]::Run()
