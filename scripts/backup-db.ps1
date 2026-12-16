# 亿嘉酒店工作台 · 数据库自动备份
# 调用方式：Windows 任务计划（登录时 + 每天 22:30），用系统 powershell.exe 5.1 执行
# 源目录：<本脚本所在工程的>\db      目标：D:\亿嘉酒店工作台\db备份\db_yyyyMMdd-HHmmss
# 说明：工作台的每个 json 都是原子写入（先写 .tmp 再改名），所以随时拷都不会拷到半截文件

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root      = Split-Path -Parent $scriptDir
$dbDir     = Join-Path $root 'db'
$destRoot  = 'D:\亿嘉酒店工作台\db备份'
$logFile   = Join-Path $destRoot '备份日志.txt'
$keepCount = 30

function Write-Log([string]$msg) {
  if (-not (Test-Path -LiteralPath $destRoot)) {
    New-Item -ItemType Directory -Path $destRoot -Force | Out-Null
  }
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  [System.IO.File]::AppendAllText($logFile, $line + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
}

if (-not (Test-Path -LiteralPath $dbDir)) {
  Write-Log "跳过：找不到数据目录 $dbDir"
  exit 1
}

if (-not (Test-Path -LiteralPath $destRoot)) {
  New-Item -ItemType Directory -Path $destRoot -Force | Out-Null
}

$stamp  = Get-Date -Format 'yyyyMMdd-HHmmss'
$target = Join-Path $destRoot "db_$stamp"

try {
  Copy-Item -LiteralPath $dbDir -Destination $target -Recurse -Force

  $srcFiles = @(Get-ChildItem -LiteralPath $dbDir -File -Recurse)
  $dstFiles = @(Get-ChildItem -LiteralPath $target -File -Recurse)
  [long]$srcBytes = 0
  [long]$dstBytes = 0
  if ($srcFiles.Count -gt 0) { $srcBytes = ($srcFiles | Measure-Object -Property Length -Sum).Sum }
  if ($dstFiles.Count -gt 0) { $dstBytes = ($dstFiles | Measure-Object -Property Length -Sum).Sum }

  if ($srcFiles.Count -ne $dstFiles.Count -or $srcBytes -ne $dstBytes) {
    Write-Log ("失败：{0}  源 {1} 个文件/{2} 字节，备份 {3} 个文件/{4} 字节，不一致" -f $stamp, $srcFiles.Count, $srcBytes, $dstFiles.Count, $dstBytes)
    exit 2
  }

  # 只保留最近 $keepCount 份
  $all = @(Get-ChildItem -LiteralPath $destRoot -Directory | Where-Object { $_.Name -like 'db_*' } | Sort-Object -Property Name -Descending)
  $removed = 0
  if ($all.Count -gt $keepCount) {
    foreach ($old in ($all | Select-Object -Skip $keepCount)) {
      Remove-Item -LiteralPath $old.FullName -Recurse -Force
      $removed++
    }
  }

  Write-Log ("成功：{0}  文件 {1} 个 / {2:N2} MB  清理旧备份 {3} 份" -f $stamp, $dstFiles.Count, ($dstBytes / 1MB), $removed)
  exit 0
}
catch {
  Write-Log "异常：$($_.Exception.Message)"
  exit 3
}