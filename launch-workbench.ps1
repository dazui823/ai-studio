$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

Add-Type -AssemblyName System.Windows.Forms

$running = Get-Process electron -ErrorAction SilentlyContinue
if ($running) {
  [System.Windows.Forms.MessageBox]::Show(
    '工作台已经在跑了。去任务栏找「承煜亿嘉酒店智能体工作台」这个窗口，Alt+Tab 也能切过去。',
    '打开工作台') | Out-Null
  exit 0
}

Start-Process -FilePath 'npm.cmd' -ArgumentList 'run','dev' -WorkingDirectory $root -WindowStyle Hidden
exit 0