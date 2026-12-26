using System.Runtime.InteropServices;

internal sealed partial class SpotifyDL
{
    const int WM_NCCALCSIZE = 0x83, WM_NCHITTEST = 0x84, WM_NCLBUTTONDOWN = 0xa1;
    const int HTMAXBUTTON = 9, HTTOP = 12;
    readonly Panel caption = new CaptionPanel();
    readonly Button maximize = new CaptionPanel.MaxButton();

    [DllImport("user32.dll")]
    static extern bool IsZoomed(IntPtr hwnd);

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int dark = 1, round = 2;
        DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
        DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));
    }

    void SetupCaption()
    {
        caption.BackColor = BackColor;
        Controls.Add(caption);
        void Add(Button button, string name, string glyph, Action action)
        {
            button.AccessibleName = name;
            button.Text = glyph;
            button.Font = new Font("Segoe MDL2 Assets", 10);
            button.ForeColor = Color.FromArgb(236, 239, 244);
            button.FlatStyle = FlatStyle.Flat;
            button.FlatAppearance.BorderSize = 0;
            button.FlatAppearance.MouseOverBackColor = name == "Close"
                ? Color.FromArgb(191, 97, 106) : Color.FromArgb(67, 76, 94);
            button.Click += (_, _) => action();
            caption.Controls.Add(button);
        }
        Add(new Button(), "Minimize", "\uE921", () => WindowState = FormWindowState.Minimized);
        Add(maximize, "Maximize", "\uE922", ToggleSize);
        Add(new Button(), "Close", "\uE8BB", Close);

        void LayoutCaption()
        {
            if (WindowState == FormWindowState.Minimized) return;
            bool full = WindowState == FormWindowState.Maximized;
            int width = LogicalToDeviceUnits(46), height = LogicalToDeviceUnits(40);
            Padding = new Padding(0, full ? 0 : LogicalToDeviceUnits(5), 0, 0);
            caption.SetBounds(ClientSize.Width - 3 * width, Padding.Top, 3 * width, height);
            for (int i = 0; i < caption.Controls.Count; i++)
                caption.Controls[i].SetBounds(i * width, 0, width, height);
            maximize.Text = full ? "\uE923" : "\uE922";
            maximize.AccessibleName = full ? "Restore" : "Maximize";
        }
        // Leave the caption hit area to the form, including the WebView child HWND.
        view.Resize += (_, _) => {
            var clip = new Region(view.ClientRectangle);
            clip.Exclude(new Rectangle(view.Width - LogicalToDeviceUnits(138), 0,
                LogicalToDeviceUnits(138), LogicalToDeviceUnits(40)));
            view.Region = clip;
        };
        Resize += (_, _) => LayoutCaption();
        DpiChanged += (_, _) => LayoutCaption();
        LayoutCaption();
    }

    void ToggleSize() => WindowState = WindowState == FormWindowState.Maximized
        ? FormWindowState.Normal : FormWindowState.Maximized;

    // Forward maximize hit testing to the top-level window for Windows 11 Snap layouts.
    sealed class CaptionPanel : Panel
    {
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST) { m.Result = -1; return; }
            base.WndProc(ref m);
        }

        public sealed class MaxButton : Button
        {
            protected override void WndProc(ref Message m)
            {
                if (m.Msg == WM_NCHITTEST) { m.Result = -1; return; }
                base.WndProc(ref m);
            }
        }
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NCCALCSIZE && m.WParam != 0)
        {
            // Keep the system resize borders, removing only the caption above the client area.
            int left = Marshal.ReadInt32(m.LParam), top = Marshal.ReadInt32(m.LParam, sizeof(int));
            base.WndProc(ref m);
            int inset = IsZoomed(Handle) ? Marshal.ReadInt32(m.LParam) - left : 0;
            Marshal.WriteInt32(m.LParam, sizeof(int), top + inset);
            m.Result = 0;
            return;
        }
        if (m.Msg == WM_NCHITTEST)
        {
            var point = PointToClient(new Point((short)(long)m.LParam, (short)((long)m.LParam >> 16)));
            if (point.Y < Padding.Top && !IsZoomed(Handle))
            {
                int edge = LogicalToDeviceUnits(8);
                m.Result = point.X < edge ? 13 : point.X >= ClientSize.Width - edge ? 14 : HTTOP;
                return;
            }
            if (caption.Bounds.Contains(point) && maximize.Bounds.Contains(point.X - caption.Left, point.Y - caption.Top))
            {
                m.Result = HTMAXBUTTON;
                return;
            }
        }
        if (m.Msg == WM_NCLBUTTONDOWN && m.WParam == HTMAXBUTTON)
        {
            ToggleSize();
            return;
        }
        base.WndProc(ref m);
    }
}
