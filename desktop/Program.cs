using System.Diagnostics;
using System.Net.Http;
using System.Text.Json;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

internal sealed partial class SpotifyDL : Form
{
    const string Home = "http://127.0.0.1:6767/";
    readonly WebView2 view = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(46, 52, 64) };
    readonly NotifyIcon tray = new();
    readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(2) };
    Process? backend;
    bool quitting;

    [STAThread]
    static void Main()
    {
        using var open = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\SpotifyDL.Show", out bool first);
        if (!first) { open.Set(); return; }
        ApplicationConfiguration.Initialize();
        using var window = new SpotifyDL();
        var listener = ThreadPool.RegisterWaitForSingleObject(open, (_, _) =>
            window.BeginInvoke(window.RestoreWindow), null, -1, false);
        Application.Run(window);
        listener.Unregister(null);
    }

    SpotifyDL()
    {
        Text = "SpotifyDL";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1320, 860);
        MinimumSize = new Size(760, 520);
        BackColor = Color.FromArgb(36, 41, 51);
        SetupCaption();
        var loading = new Label { Text = "Starting SpotifyDL…", ForeColor = Color.White,
            Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter };
        Controls.Add(loading);
        caption.BringToFront();
        tray.Icon = Icon;
        tray.Text = "SpotifyDL";
        tray.ContextMenuStrip = new ContextMenuStrip();
        tray.ContextMenuStrip.Items.Add("Open SpotifyDL", null, (_, _) => RestoreWindow());
        tray.ContextMenuStrip.Items.Add("Quit SpotifyDL", null, (_, _) => Quit());
        tray.DoubleClick += (_, _) => RestoreWindow();
        tray.Visible = true;
        FormClosing += (_, e) => {
            if (!quitting && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); }
        };
        Shown += async (_, _) => {
            try {
                await StartServer();
                var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "SpotifyDL", "WebView");
                var env = await CoreWebView2Environment.CreateAsync(userDataFolder: folder);
                loading.Dispose();
                Controls.Add(view);
                view.BringToFront();
                caption.BringToFront();
                await view.EnsureCoreWebView2Async(env);
                view.CoreWebView2.Settings.IsNonClientRegionSupportEnabled = true;
                view.CoreWebView2.Settings.IsZoomControlEnabled = false;
                await view.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                    "document.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('desktop'));");
                view.CoreWebView2.NewWindowRequested += (_, e) => { e.Handled = true; External(e.Uri); };
                view.CoreWebView2.NavigationStarting += (_, e) => {
                    if (!e.Uri.StartsWith(Home, StringComparison.OrdinalIgnoreCase)) {
                        e.Cancel = true;
                        if (e.IsUserInitiated) External(e.Uri);
                    }
                };
                view.Source = new Uri(Home);
            } catch (Exception ex) {
                var log = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "SpotifyDL", "startup-error.log");
                Directory.CreateDirectory(Path.GetDirectoryName(log)!);
                File.WriteAllText(log, ex.ToString());
                MessageBox.Show(ex.Message, "SpotifyDL could not start");
                Quit();
            }
        };
    }

    static void External(string url)
    {
        if (Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme is "https" or "http")
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
    }

    void RestoreWindow()
    {
        Show();
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
    }

    async Task<bool> Ready()
    {
        try {
            using var json = JsonDocument.Parse(await http.GetStringAsync(Home + "queue/downloads/state"));
            if (!json.RootElement.TryGetProperty("total", out _))
                throw new InvalidOperationException("Port 6767 is running an older server. Close it before starting SpotifyDL.");
            return true;
        } catch (HttpRequestException ex) when (ex.StatusCode == null) { return false; }
    }

    async Task StartServer()
    {
        if (System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties()
            .GetActiveTcpListeners().Any(endpoint => endpoint.Port == 6767) && await Ready()) return;
        var root = AppContext.BaseDirectory;
        backend = Process.Start(new ProcessStartInfo(Path.Combine(root, @"api\.venv\Scripts\python.exe"), "desktop/server.py") {
            WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true
        }) ?? throw new InvalidOperationException("Could not launch the local server.");
        for (int i = 0; i < 60; i++) {
            await Task.Delay(250);
            if (backend.HasExited) break;
            if (System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties()
                .GetActiveTcpListeners().Any(endpoint => endpoint.Port == 6767) && await Ready()) return;
        }
        throw new InvalidOperationException("The local server did not start. Check the SpotifyDL logs.");
    }

    void Quit()
    {
        quitting = true;
        Close();
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        tray.Dispose();
        view.Dispose();
        if (backend is { HasExited: false }) {
            backend.StandardInput.Close();
            backend.WaitForExit(5000);
        }
        backend?.Dispose();
        http.Dispose();
        base.OnFormClosed(e);
    }
}
