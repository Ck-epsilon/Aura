# AuraFolio 副档验收（重启后运行一次）
# 只读：检查 sidecar 文件、计划状态机、state.json 的图、启动器日志里的桥错误。
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-sidecar.ps1
param(
  [string]$Workspace = 'E:\workspace\demo',
  [string]$LogPath = (Join-Path $env:APPDATA 'aurafolio-launcher\launcher.log')
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$sidecar = Join-Path $Workspace '.aurafolio'
$results = [ordered]@{}

function Add-Result([string]$name, [bool]$ok, [string]$detail) {
  $results[$name] = [pscustomobject]@{ ok = $ok; detail = $detail }
}

$dossier = Join-Path $sidecar 'dossier.md'
if (Test-Path $dossier) {
  $text = Get-Content $dossier -Raw -Encoding UTF8
  $stamp = (Get-Item $dossier).LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss')
  Add-Result 'dossier.md' $true "$($text.Length) 字 · 修改于 $stamp"
} else {
  Add-Result 'dossier.md' $false '不存在'
}

$statePath = Join-Path $sidecar 'state.json'
if (Test-Path $statePath) {
  $dagRaw = & node (Join-Path $PSScriptRoot 'dag-check.cjs') $statePath 2>&1
  try {
    $dag = $dagRaw | ConvertFrom-Json
    $state = Get-Content $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
    Add-Result 'state.json' ([bool]$dag.acyclic) ("$($state.status) · $($dag.nodes) 节点 / $($dag.edges) 边 · 无环=$($dag.acyclic)")
  } catch {
    Add-Result 'state.json' $false ("解析失败: " + $dagRaw)
  }
} else {
  Add-Result 'state.json' $false '不存在'
}

$ledger = Join-Path $sidecar 'ledger.jsonl'
if (Test-Path $ledger) {
  $lines = @(Get-Content $ledger -Encoding UTF8 | Where-Object { $_.Trim() -ne '' }).Count
  Add-Result 'ledger.jsonl' $true "$lines 条"
} else {
  Add-Result 'ledger.jsonl' $false '不存在（回执尚未写入，预期）'
}

# 外置计划状态机：状态/依赖/环/证据都是契约，坏了就不许说“记得做”。
$plan = Join-Path $sidecar 'plan.json'
if (Test-Path $plan) {
  $planRaw = & node (Join-Path $PSScriptRoot 'plan-check.cjs') --plan $plan --json 2>&1
  try {
    $planResult = ($planRaw | Select-Object -Last 1) | ConvertFrom-Json
    $c = $planResult.counts
    Add-Result 'plan.json' ([bool]$planResult.pass) ("$($c.items) 项 · verified=$($c.verified) doing=$($c.doing) todo=$($c.todo) blocked=$($c.blocked) · 错误=$($c.errors)")
  } catch {
    Add-Result 'plan.json' $false ("解析失败: " + ($planRaw -join ' '))
  }
} else {
  Add-Result 'plan.json' $false '不存在'
}

if (Test-Path $LogPath) {
  $bridgeErrors = @(Select-String -Path $LogPath -Pattern 'file bridge error' -ErrorAction SilentlyContinue)
  Add-Result 'launcher bridge' ($bridgeErrors.Count -eq 0) ("file bridge error 出现 $($bridgeErrors.Count) 次")
  $lastBoot = @(Select-String -Path $LogPath -Pattern 'packages ready|version ok' -ErrorAction SilentlyContinue | Select-Object -Last 1)
  if ($lastBoot.Count -gt 0) { Add-Result 'launcher 最近启动' $true $lastBoot[0].Line.Trim() }
} else {
  Add-Result 'launcher bridge' $false '找不到 launcher.log'
}

# 桥逻辑自身的往返测试（写→读→stat→拒绝），无需重启
$bridgeTest = & node (Join-Path $PSScriptRoot 'test-bridge.cjs') 2>&1
$bridgeOk = $bridgeTest -match '"pass":true'
Add-Result 'bridge 往返测试' $bridgeOk ($bridgeTest | Select-Object -First 1)

$failed = 0
foreach ($key in $results.Keys) {
  $row = $results[$key]
  $mark = if ($row.ok) { 'PASS' } else { 'FAIL' }
  if (-not $row.ok) { $failed += 1 }
  '{0,-20} {1,-4} {2}' -f $key, $mark, $row.detail
}

''
if ($failed -eq 0) {
  '结果：全部通过'
} else {
  "结果：$failed 项未通过（缺失项不一定是 bug，见 docs/project-sidecar.md 的「未闭合项」）"
}
