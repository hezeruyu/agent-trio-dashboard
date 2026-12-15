using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Media;
using System.Threading;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// Only hosts the loopback observer supplied by this version's launcher.
sealed class Companion : Form {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr dpi);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr w, IntPtr l);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int key, ref int value, int length);
    [StructLayout(LayoutKind.Sequential)]
    struct Margins { public int left, right, top, bottom; }
    [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref Margins margins);
    bool backdrop;

    readonly WebView2 browser = new WebView2();
    readonly NotifyIcon tray = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly string home;
    readonly string title;
    readonly Icon badge;
    string view = "mini";
    string state = "连接中";
    bool automatic = true, muted = true, exiting, pinned = true, ready;
    ToolStripMenuItem pin, pause, silent, translucent, cutout;
    Point anchor;
    Rectangle area;
    float scale;

    [STAThread]
    static int Main(string[] args) {
        int port;
        if (args.Length != 1 || !Int32.TryParse(args[0],out port) || port < 1 || port > 65535) return 2;
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {}
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var app = new Companion(port)) Application.Run(app);
        return Environment.ExitCode;
    }

    ToolStripMenuItem Item(string label, Action action) {
        var item = new ToolStripMenuItem(label);
        item.Click += delegate { action(); };
        menu.Items.Add(item);
        return item;
    }

    Companion(int port) {
        home = "http://127.0.0.1:" + port + "/?desktop=1&companion=1";
        title = "Agent Trio Live [" + port + "]";
        badge = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Icon = badge;
        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.FromArgb(218,230,255);
        area = Screen.PrimaryScreen.WorkingArea;
        anchor = new Point(area.Right-20,area.Bottom-20);
        browser.Dock = DockStyle.Fill;
        browser.DefaultBackgroundColor = Color.Transparent;
        Controls.Add(browser);
        Item("显示迷你窗",delegate { Present("mini"); });
        Item("打开完整看板",delegate { Present("full"); });
        Item("隐藏到托盘",Hide);
        menu.Items.Add(new ToolStripSeparator());
        pin = Item("迷你窗和交接窗置顶",TogglePin);
        pause = Item("暂停自动弹出",delegate {
            automatic = !automatic;
            pause.Checked = !automatic;
            NotifyPage(automatic ? "resume" : "pause");
        });
        silent = Item("静音",delegate { muted = !muted; silent.Checked = muted; });
        silent.Checked = true;
        cutout = Item("迷你窗透明背景",delegate {
            cutout.Checked = !cutout.Checked;
            ApplyGlass();
        });
        translucent = Item("半透明窗口",delegate {
            translucent.Checked = !translucent.Checked;
            ApplyGlass();
        });
        menu.Items.Add(new ToolStripSeparator());
        Item("退出（下次派单重开）",ExitApp);
        tray.Icon = badge;
        tray.ContextMenuStrip = menu;
        tray.Text = "Agent Trio";
        tray.DoubleClick += delegate { Present("full"); };
        tray.Visible = true;
        LayoutView("mini");
        ResizeEnd += delegate {
            if (view != "full") {
                area = Screen.FromControl(this).WorkingArea;
                anchor = new Point(Right,Bottom);
            }
        };
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (!exiting && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); }
        };
        FormClosed += delegate {
            tray.Visible = false;
            tray.Dispose();
            menu.Dispose();
            badge.Dispose();
        };
    }

    void ApplyBackdrop(bool enable) {
        if (enable == backdrop) return;
        // DWMWA_SYSTEMBACKDROP_TYPE. A rejected attribute (e.g. Windows 10)
        // leaves the existing WebView background intact.
        int material = enable ? 3 : 1; // transient window / none
        if (DwmSetWindowAttribute(Handle,38,ref material,sizeof(int)) != 0) return;
        var frame = new Margins { left = enable ? -1 : 0 };
        if (DwmExtendFrameIntoClientArea(Handle,ref frame) != 0) {
            material = 1;
            DwmSetWindowAttribute(Handle,38,ref material,sizeof(int));
            enable = false;
        }
        backdrop = enable;
        BackColor = enable ? Color.Black : Color.FromArgb(218,230,255);
        Invalidate();
    }

    void ApplyGlass() {
        bool clear = cutout.Checked && view == "mini";
        TransparencyKey = clear ? Color.FromArgb(195,211,255) : Color.Empty;
        Opacity = !clear && translucent.Checked ? .88 : 1;
        ApplyBackdrop(!clear && !translucent.Checked && !SystemInformation.HighContrast);
        ApplyCorners();
        NotifyPage(clear ? "clear" : backdrop ? "acrylic" : "glass");
    }

    void LayoutView(string target) {
        view = target;
        using (Graphics g = CreateGraphics()) scale = g.DpiX / 96f;
        area = Screen.FromPoint(new Point(anchor.X-1,anchor.Y-1)).WorkingArea;
        bool full = view == "full";
        int w = Math.Min(area.Width, (int)((full ? 1280 : view == "stage" ? 780 : 390)*scale));
        int h = Math.Min(area.Height, (int)((full ? 870 : view == "stage" ? 570 : 258)*scale));
        int left = full ? area.Left+(area.Width-w)/2 : Math.Max(area.Left,Math.Min(area.Right,anchor.X)-w);
        int top = full ? area.Top+(area.Height-h)/2 : Math.Max(area.Top,Math.Min(area.Bottom,anchor.Y)-h);
        // Do not let the old rounded client region clip the new background.
        // While the child is visible WinForms excludes its pixels from WM_PAINT.
        bool resizing = Visible && ClientSize != new Size(w,h);
        if (resizing) {
            browser.Visible = false;
            Region = null;
        }
        Bounds = new Rectangle(left,top,w,h);
        TopMost = pinned && !full;
        pin.Checked = pinned;
        ApplyGlass();
        if (resizing) {
            Invalidate();
            Update();
            browser.Visible = true;
        }
        Caption();
    }

    void ApplyCorners() {
        // Let the compositor clip the entire surface, including the acrylic.
        // Layered windows and older Windows versions need a region instead.
        bool layered = TransparencyKey != Color.Empty || Opacity < 1;
        int corners = layered ? 1 : 2; // DWMWCP_DONOTROUND / ROUND
        int noBorder = -2; // DWMWA_COLOR_NONE
        DwmSetWindowAttribute(Handle,34,ref noBorder,sizeof(int));
        if (DwmSetWindowAttribute(Handle,33,ref corners,sizeof(int)) == 0 && !layered) {
            Region = null;
            return;
        }
        int w = ClientSize.Width, h = ClientSize.Height;
        int d = Math.Min(Math.Min(w,h),(int)(40 * scale));
        using (var outline = new GraphicsPath()) {
            outline.AddArc(0,0,d,d,180,90);
            outline.AddArc(w-d,0,d,d,270,90);
            outline.AddArc(w-d,h-d,d,d,0,90);
            outline.AddArc(0,h-d,d,d,90,90);
            outline.CloseFigure();
            Region = new Region(outline);
        }
    }

    void Caption() {
        Text = title + " · " + view + " · " + state;
        tray.Text = "Agent Trio · " + state;
    }
    void TogglePin() {
        pinned = !pinned;
        pin.Checked = pinned;
        TopMost = pinned && view != "full";
        NotifyPage(pinned ? "pinned" : "unpinned");
    }
    void NotifyPage(string message) {
        if (ready && !exiting) browser.CoreWebView2.PostWebMessageAsString(message);
    }
    void Present(string target) {
        if (target != null) NotifyPage(target);
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Show();
        Activate();
        SetForegroundWindow(Handle);
    }
    void ExitApp() { exiting = true; Close(); }

    void Listen() {
        try {
            string line;
            while ((line = Console.ReadLine()) != null) {
                string command = line;
                BeginInvoke(new Action(delegate {
                    if (command == "open") Present(null);
                    if (command == "wake" && automatic) Present(null);
                    if (command == "exit") ExitApp();
                }));
            }
            BeginInvoke(new Action(ExitApp));
        } catch (InvalidOperationException) {}
        catch (IOException) { if (!exiting) BeginInvoke(new Action(ExitApp)); }
    }

    void FromPage(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
        if (e.Source != home || exiting) return;
        string msg;
        try { msg = e.TryGetWebMessageAsString(); } catch (ArgumentException) { return; }
        switch (msg) {
            case "mini": case "stage": case "full":
                if (view != msg) LayoutView(msg);
                break;
            case "pin": TogglePin(); break;
            case "hide": Hide(); break;
            case "menu": menu.Show(Cursor.Position); break;
            case "drag":
                // WM_NCLBUTTONDOWN expects screen coordinates, including negative
                // coordinates on monitors to the left or above the primary screen.
                Point mouse = Cursor.Position;
                ReleaseCapture();
                SendMessage(Handle,0x00A1,new IntPtr(2),new IntPtr((mouse.Y << 16) | (mouse.X & 0xffff)));
                break;
            case "ready":
                ready = true;
                ApplyGlass();
                NotifyPage(automatic ? "resume" : "pause");
                NotifyPage(pinned ? "pinned" : "unpinned");
                break;
            case "arrived":
                if (!muted) SystemSounds.Asterisk.Play();
                break;
        }
    }

    protected override async void OnShown(EventArgs e) {
        base.OnShown(e);
        try {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AgentTrio","WebView");
            var env = await CoreWebView2Environment.CreateAsync(null,dir);
            await browser.EnsureCoreWebView2Async(env);
            if (exiting) return;
            var core = browser.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.NavigationStarting += (s,ev) => { if (ev.Uri != home) ev.Cancel = true; };
            core.NewWindowRequested += (s,ev) => { ev.Handled = true; };
            core.PermissionRequested += (s,ev) => { ev.State = CoreWebView2PermissionState.Deny; };
            core.WebMessageReceived += FromPage;
            core.DocumentTitleChanged += delegate {
                var caption = core.DocumentTitle;
                state = caption.StartsWith(title + " · ") ? caption.Substring(title.Length + 3) : "待机";
                if (state.Length > 22) state = "运行中";
                Caption();
            };
            new Thread(Listen) {IsBackground = true}.Start();
            core.Navigate(home);
        } catch (Exception) { Environment.ExitCode = 2; ExitApp(); }
    }
}
