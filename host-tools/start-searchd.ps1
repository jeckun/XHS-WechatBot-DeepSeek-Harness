# 启动本地检索服务（宿主机常驻）。已在运行则直接退出。
# 开机自启：注册计划任务
#   schtasks /Create /SC ONLOGON /TN "xhs-dian-searchd" /TR "powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\jecku\Workspace\xhs-dian\host-tools\start-searchd.ps1" /F
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node).Source

$running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*searchd.mjs*" }
if ($running) {
  Write-Output "searchd 已在运行 (pid=$($running.ProcessId))"
  exit 0
}

Start-Process -FilePath $node `
  -ArgumentList "host-tools/searchd.mjs" `
  -WorkingDirectory $root `
  -RedirectStandardOutput (Join-Path $root "data\logs\searchd.log") `
  -RedirectStandardError (Join-Path $root "data\logs\searchd.err.log") `
  -WindowStyle Hidden

Start-Sleep -Seconds 2
try {
  $h = Invoke-WebRequest -Uri "http://127.0.0.1:7788/health" -UseBasicParsing -TimeoutSec 10
  Write-Output "searchd 已启动：$($h.Content)"
} catch {
  Write-Output "searchd 启动失败，查看 data\logs\searchd.err.log"
  exit 1
}
