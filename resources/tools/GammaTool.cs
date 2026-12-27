using System;
using System.Runtime.InteropServices;

class GammaTool {
    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }
    delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdcMonitor, ref RECT lprcMonitor, IntPtr dwData);
    [DllImport("user32.dll")]
    static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);
    [DllImport("user32.dll")]
    static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
    [DllImport("gdi32.dll")]
    static extern bool SetDeviceGammaRamp(IntPtr hDC, [MarshalAs(UnmanagedType.LPArray, SizeConst = 768)] ushort[] lpRamp);

    static ushort[] ramp;
    static int applied = 0;

    static bool Callback(IntPtr hMonitor, IntPtr hdcMonitor, ref RECT rect, IntPtr data) {
        IntPtr hdc = hdcMonitor != IntPtr.Zero ? hdcMonitor : GetDC(IntPtr.Zero);
        if (hdc != IntPtr.Zero) {
            if (SetDeviceGammaRamp(hdc, ramp)) applied++;
            if (hdcMonitor == IntPtr.Zero) ReleaseDC(IntPtr.Zero, hdc);
        }
        return true;
    }

    static double Clamp(double v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

    static int Main(string[] args) {
        ramp = new ushort[768];
        if (args.Length > 0 && args[0].ToLower() == "reset") {
            for (int i = 0; i < 256; i++) {
                ushort v = (ushort)(i * 257);
                ramp[i] = v; ramp[256 + i] = v; ramp[512 + i] = v;
            }
        } else if (args.Length >= 5 && args[0].ToLower() == "apply") {
            double b = double.Parse(args[1]);   // 20..80, 50 = 1.0
            double c = double.Parse(args[2]);   // 20..80, 50 = 1.0
            double g = double.Parse(args[3]);   // 20..80, 50 = 1.0
            double k = double.Parse(args[4]);   // kelvin 4500..9000
            double brightness = b / 50.0;
            double contrast = c / 50.0;
            double gammaExp = 0.5 + g / 100.0;
            double rm = 1.0, gm = 1.0, bm = 1.0;
            if (k > 6500) rm = 1.0 + (k - 6500.0) / 6500.0 * 0.14;
            else if (k < 6500) bm = 1.0 - (6500.0 - k) / 6500.0 * 0.16;
            double norm = Math.Max(rm, Math.Max(gm, bm));
            rm /= norm; gm /= norm; bm /= norm;
            for (int i = 0; i < 256; i++) {
                double x = i / 255.0;
                double v = Math.Pow(x, 1.0 / gammaExp);
                v = (v - 0.5) * contrast + 0.5;
                v = v * brightness;
                ramp[i] = (ushort)Math.Round(Clamp(v * rm) * 65535.0);
                ramp[256 + i] = (ushort)Math.Round(Clamp(v * gm) * 65535.0);
                ramp[512 + i] = (ushort)Math.Round(Clamp(v * bm) * 65535.0);
            }
        } else if (args.Length >= 2 && args[0].ToLower() == "applycurves") {
            // 精确曲线模式：文件内为 768 个整数（R 256 + G 256 + B 256，范围 0..65535）
            string text = System.IO.File.ReadAllText(args[1]);
            string[] parts = text.Split(new char[] { ' ', '\n', '\r', '\t', ',' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length < 768) { Console.WriteLine("{\"applied\":0,\"error\":\"need 768 values\"}"); return 3; }
            for (int i = 0; i < 768; i++) {
                int v;
                if (!int.TryParse(parts[i], out v)) v = 0;
                if (v < 0) v = 0;
                if (v > 65535) v = 65535;
                ramp[i] = (ushort)v;
            }
        } else {
            Console.WriteLine("usage: GammaTool apply <b> <c> <g> <k> | applycurves <file> | reset");
            return 2;
        }
        applied = 0;
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, Callback, IntPtr.Zero);
        if (applied == 0) {
            IntPtr dc = GetDC(IntPtr.Zero);
            if (dc != IntPtr.Zero) {
                if (SetDeviceGammaRamp(dc, ramp)) applied++;
                ReleaseDC(IntPtr.Zero, dc);
            }
        }
        Console.WriteLine("{\"applied\":" + applied + "}");
        return applied > 0 ? 0 : 1;
    }
}
