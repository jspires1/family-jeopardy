// Is this laptop running on battery? Windows slows the processor down then, which makes the host's voice and the
// listening several times slower, so the host page says to plug it in. (Windows only; elsewhere it says nothing.)
const { execFile } = require('child_process');
let onBattery = false;
function check(changed) {
  if (process.platform !== 'win32') return;
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_Battery).BatteryStatus'], { windowsHide: true, timeout: 15000 }, (err, out) => {
    if (err) return;
    const now = String(out).trim() === '1'; // 1 = discharging
    if (now !== onBattery) { onBattery = now; changed(); }
  });
}
function watch(changed) { check(changed); setInterval(check, 120000, changed); }
module.exports = { watch, get onBattery() { return onBattery; } };
