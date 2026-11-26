# 实时查看 xhs-dian 运行情况（只读监视窗口）
# 用法：右键"使用 PowerShell 运行"，或在终端执行 powershell -File tools/watch.ps1

$ErrorActionPreference = "SilentlyContinue"
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root "data\logs"

function Show-Header {
    Clear-Host
    Write-Host "=== 小红书口播文稿收集 · 实时监控 ===" -ForegroundColor Cyan
    Write-Host ("时间: " + (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")) -ForegroundColor DarkGray
    $day = (Get-Date).ToString("yyyy-MM-dd")
    $log = Join-Path $logDir "run-$day.log"
    Write-Host ("日志: " + $log) -ForegroundColor DarkGray
    Write-Host ""
}

function Show-Queue {
    Push-Location $root
    $stats = node src/cli.mjs stats 2>$null | Out-String
    Pop-Location
    Write-Host "--- 队列 ---" -ForegroundColor Yellow
    ($stats -split "`n" | Where-Object { $_.Trim() }) | ForEach-Object { Write-Host $_ }
    Write-Host ""
    Write-Host "--- 运行日志（按 Ctrl+C 退出）---" -ForegroundColor Yellow
}

function Format-Line($line) {
    try {
        $o = $line | ConvertFrom-Json
        $t = ([datetime]$o.t).ToLocalTime().ToString("HH:mm:ss")
        $extra = @()
        foreach ($k in @("id", "title", "msg", "head", "tag", "matched", "category", "reason", "untilMin", "left", "n", "noteId", "len")) {
            if ($null -ne $o.$k -and "$($o.$k)" -ne "") { $extra += "$k=$($o.$k)" }
        }
        $color = switch ($o.level) {
            "warn" { "Yellow" }
            "error" { "Red" }
            default { "Gray" }
        }
        Write-Host ("{0} {1,-5} {2,-24} {3}" -f $t, $o.level, $o.ev, ($extra -join "  ")) -ForegroundColor $color
    } catch {
        Write-Host $line
    }
}

Show-Header
Show-Queue

$day = (Get-Date).ToString("yyyy-MM-dd")
$log = Join-Path $logDir "run-$day.log"

if (-not (Test-Path $log)) {
    Write-Host "今天的日志还没生成，等待服务写入…" -ForegroundColor DarkYellow
    while (-not (Test-Path $log)) { Start-Sleep -Seconds 3 }
}

Get-Content $log -Tail 25 | ForEach-Object { Format-Line $_ }
Get-Content $log -Wait -Tail 0 | ForEach-Object { Format-Line $_ }
