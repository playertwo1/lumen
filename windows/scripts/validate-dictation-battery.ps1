<#
.SYNOPSIS
  Guided 30-phrase PT-BR Windows dictation validation harness and A/B release gate.

.DESCRIPTION
  Runs the fixed 30-phrase PT-BR battery (10 ChatGPT, 10 Word, 10 VS Code), pairs operator-verified
  direct field insertion checks (without manual Ctrl+V and without automatic message send) with
  local %LOCALAPPDATA%\Coucou\Flow\dictation-telemetry.jsonl timings, and outputs privacy-safe JSON
  and Markdown reports (no audio, dictated text, window titles, or clipboard contents).

  In A/B diff mode (-BaselineReport and -CandidateReport), enforces release gate rules:
  - Same PC label, engine profile, and phrase battery
  - Higher verified insertion rate (or 100% parity when baseline is already 100%, or -AllowEqualInsertionRate)
  - No p95 post-Alt-release latency regression beyond -MaxP95RegressionMs (default 150 ms)
  - Zero automatic message sends
#>
[CmdletBinding()]
param(
  [string]$BuildLabel = "candidate",
  [string]$AppVersion = "",
  [switch]$Installed,
  [ValidateSet("parakeet", "whisper", "arara_pt_br")]
  [string]$EngineProfile = "arara_pt_br",
  [string]$MachineLabel = "reference-pc",
  [string]$PhrasesPath = "",
  [string]$TelemetryPath = "",
  [string]$OutputDir = "",
  [string]$ResponsesPath = "",
  [string]$BaselineReport = "",
  [string]$CandidateReport = "",
  [int]$MaxP95RegressionMs = 150,
  [switch]$AllowEqualInsertionRate
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Get-Percentile {
  param([double[]]$Values, [double]$Percent)
  if (-not $Values -or $Values.Count -eq 0) {
    return $null
  }
  $sorted = @($Values | Sort-Object)
  $rank = [int][Math]::Ceiling(($Percent / 100.0) * $sorted.Count)
  $idx = [Math]::Max(0, [Math]::Min($sorted.Count - 1, $rank - 1))
  return [int][Math]::Round($sorted[$idx])
}

function Get-InstalledLumenVersion {
  $roots = @(
    "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
    "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall"
  )
  foreach ($root in $roots) {
    if (-not (Test-Path -LiteralPath $root)) { continue }
    foreach ($key in Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue) {
      $app = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
      if ($app -and $app.PSObject.Properties["DisplayName"] -and $app.DisplayName -eq "Lumen") {
        if ($app.PSObject.Properties["DisplayVersion"] -and $app.DisplayVersion) {
          return [string]$app.DisplayVersion
        }
      }
    }
  }
  return $null
}

function Resolve-AppVersion {
  param([string]$ExplicitVersion, [bool]$UseInstalled)
  if ($ExplicitVersion) { return $ExplicitVersion }
  if ($UseInstalled) {
    $installedVer = Get-InstalledLumenVersion
    if ($installedVer) { return $installedVer }
  }
  $pkgPath = Join-Path $PSScriptRoot "..\package.json"
  if (Test-Path -LiteralPath $pkgPath) {
    $pkg = Get-Content -Raw -LiteralPath $pkgPath | ConvertFrom-Json
    if ($pkg.version) { return [string]$pkg.version }
  }
  return "unknown"
}

function Read-TelemetryEvents {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) {
    return @()
  }
  $events = New-Object System.Collections.Generic.List[object]
  foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
    $trimmed = $line.Trim()
    if (-not $trimmed) { continue }
    try {
      $events.Add(($trimmed | ConvertFrom-Json))
    } catch {
      # Skip malformed lines defensively.
    }
  }
  return ,$events.ToArray()
}

function Read-YesNo {
  param([string]$Prompt, [bool]$DefaultValue)
  $suffix = if ($DefaultValue) { "[S/n]" } else { "[s/N]" }
  while ($true) {
    $answer = (Read-Host "$Prompt $suffix").Trim().ToLowerInvariant()
    if (-not $answer) { return $DefaultValue }
    if ($answer -in @("s", "sim", "y", "yes")) { return $true }
    if ($answer -in @("n", "nao", "não", "no")) { return $false }
    Write-Host "Responda com s (sim) ou n (nao)." -ForegroundColor Yellow
  }
}

function Format-OptMs {
  param($Value)
  if ($null -eq $Value) { return "-" }
  return "$Value ms"
}

function Invoke-AbGate {
  param(
    [string]$BaselinePath,
    [string]$CandidatePath,
    [int]$ThresholdMs,
    [bool]$AllowEqual,
    [string]$OutDir
  )
  if (-not (Test-Path -LiteralPath $BaselinePath)) {
    throw "Baseline report not found: $BaselinePath"
  }
  if (-not (Test-Path -LiteralPath $CandidatePath)) {
    throw "Candidate report not found: $CandidatePath"
  }

  $base = Get-Content -Raw -LiteralPath $BaselinePath -Encoding UTF8 | ConvertFrom-Json
  $cand = Get-Content -Raw -LiteralPath $CandidatePath -Encoding UTF8 | ConvertFrom-Json

  $failures = New-Object System.Collections.Generic.List[string]

  if ($base.machine_label -ne $cand.machine_label) {
    $failures.Add("machine_mismatch: baseline='$($base.machine_label)' vs candidate='$($cand.machine_label)'")
  }
  if ($base.engine_profile -ne $cand.engine_profile) {
    $failures.Add("engine_mismatch: baseline='$($base.engine_profile)' vs candidate='$($cand.engine_profile)'")
  }
  if ($base.battery_id -ne $cand.battery_id -or $base.summary.total_phrases -ne $cand.summary.total_phrases) {
    $failures.Add("battery_mismatch: baseline='$($base.battery_id)' ($($base.summary.total_phrases)) vs candidate='$($cand.battery_id)' ($($cand.summary.total_phrases))")
  }

  $baseRate = [double]$base.summary.verified_insertion_rate_pct
  $candRate = [double]$cand.summary.verified_insertion_rate_pct
  $rateDelta = [Math]::Round($candRate - $baseRate, 1)

  if ($candRate -lt $baseRate) {
    $failures.Add("insertion_rate_dropped: baseline=$baseRate% vs candidate=$candRate%")
  } elseif (-not $AllowEqual -and $baseRate -lt 100.0 -and $candRate -le $baseRate) {
    $failures.Add("insertion_rate_not_improved: baseline=$baseRate% vs candidate=$candRate% (pass -AllowEqualInsertionRate for parity checks)")
  }

  $candAutoSend = [int]$cand.summary.auto_send_count
  if ($candAutoSend -gt 0) {
    $failures.Add("auto_send_detected: candidate auto_send_count=$candAutoSend (must be 0)")
  }

  $p95Delta = $null
  if ($null -ne $base.summary.latency_ms.p95 -and $null -ne $cand.summary.latency_ms.p95) {
    $p95Delta = [int]$cand.summary.latency_ms.p95 - [int]$base.summary.latency_ms.p95
    if ($p95Delta -gt $ThresholdMs) {
      $failures.Add("p95_latency_regressed: delta=+$p95Delta ms > threshold=$ThresholdMs ms")
    }
  }

  $warmP95Delta = $null
  if ($null -ne $base.summary.latency_ms.warm_p95 -and $null -ne $cand.summary.latency_ms.warm_p95) {
    $warmP95Delta = [int]$cand.summary.latency_ms.warm_p95 - [int]$base.summary.latency_ms.warm_p95
    if ($warmP95Delta -gt $ThresholdMs) {
      $failures.Add("warm_p95_latency_regressed: delta=+$warmP95Delta ms > threshold=$ThresholdMs ms")
    }
  }

  $passed = ($failures.Count -eq 0)
  $status = if ($passed) { "PASS" } else { "FAIL" }

  $diffReport = [ordered]@{
    schema_version           = 1
    generated_at_utc         = [DateTimeOffset]::UtcNow.ToString("o")
    status                   = $status
    gate_passed              = $passed
    max_p95_regression_ms    = $ThresholdMs
    machine_label            = $cand.machine_label
    engine_profile           = $cand.engine_profile
    battery_id               = $cand.battery_id
    baseline                 = [ordered]@{
      build_label               = $base.build_label
      app_version               = $base.app_version
      verified_insertion_rate   = $baseRate
      sent_by_lumen_rate        = [double]$base.summary.sent_by_lumen_rate_pct
      auto_send_count           = [int]$base.summary.auto_send_count
      p50_ms                    = $base.summary.latency_ms.p50
      p95_ms                    = $base.summary.latency_ms.p95
      warm_p95_ms               = $base.summary.latency_ms.warm_p95
    }
    candidate                = [ordered]@{
      build_label               = $cand.build_label
      app_version               = $cand.app_version
      verified_insertion_rate   = $candRate
      sent_by_lumen_rate        = [double]$cand.summary.sent_by_lumen_rate_pct
      auto_send_count           = $candAutoSend
      p50_ms                    = $cand.summary.latency_ms.p50
      p95_ms                    = $cand.summary.latency_ms.p95
      warm_p95_ms               = $cand.summary.latency_ms.warm_p95
    }
    deltas                   = [ordered]@{
      verified_insertion_rate_pct = $rateDelta
      p95_ms                      = $p95Delta
      warm_p95_ms                 = $warmP95Delta
    }
    failures                 = $failures.ToArray()
  }

  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
  $stamp = [DateTimeOffset]::UtcNow.ToString("yyyyMMdd-HHmmss")
  $jsonPath = Join-Path $OutDir "ab-diff-$stamp.json"
  $mdPath = Join-Path $OutDir "ab-diff-$stamp.md"

  [IO.File]::WriteAllText($jsonPath, ($diffReport | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))

  $md = @(
    "# Relatorio A/B de Ditado PT-BR — $status"
    ""
    "- **Maquina:** $($cand.machine_label)"
    "- **Motor:** $($cand.engine_profile)"
    "- **Bateria:** $($cand.battery_id)"
    "- **Limite de regressao p95:** +$ThresholdMs ms"
    ""
    "| Metrica | Baseline ($($base.app_version)) | Candidato ($($cand.app_version)) | Delta |"
    "|---|---:|---:|---:|"
    "| Insercao verificada no campo | $baseRate% | $candRate% | $rateDelta pp |"
    "| Enviado pelo Lumen (telemetria) | $($base.summary.sent_by_lumen_rate_pct)% | $($cand.summary.sent_by_lumen_rate_pct)% | - |"
    "| Envios automaticos (Enter) | $($base.summary.auto_send_count) | $candAutoSend | - |"
    "| Latencia p50 pos-Alt | $(Format-OptMs $base.summary.latency_ms.p50) | $(Format-OptMs $cand.summary.latency_ms.p50) | - |"
    "| Latencia p95 pos-Alt | $(Format-OptMs $base.summary.latency_ms.p95) | $(Format-OptMs $cand.summary.latency_ms.p95) | $(Format-OptMs $p95Delta) |"
    "| Latencia p95 aquecido | $(Format-OptMs $base.summary.latency_ms.warm_p95) | $(Format-OptMs $cand.summary.latency_ms.warm_p95) | $(Format-OptMs $warmP95Delta) |"
    ""
  )
  if ($failures.Count -gt 0) {
    $md += "## Falhas do Gate"
    foreach ($f in $failures) {
      $md += "- $f"
    }
  } else {
    $md += "## Gate"
    $md += "- Aprovado: taxa verificada atendeu ao criterio, sem regressao de p95 e zero envios automaticos."
  }
  [IO.File]::WriteAllText($mdPath, ($md -join "`n") + "`n", [Text.UTF8Encoding]::new($false))

  Write-Output "A/B Gate: $status"
  Write-Output "JSON: $jsonPath"
  Write-Output "Markdown: $mdPath"
  if (-not $passed) {
    foreach ($f in $failures) {
      Write-Error "GATE FAIL: $f" -ErrorAction Continue
    }
    exit 1
  }
  exit 0
}

if (-not $OutputDir) {
  $baseTemp = if ($env:TEMP) { $env:TEMP } else { [IO.Path]::GetTempPath() }
  $OutputDir = Join-Path $baseTemp "lumen-dictation-validation"
}

if ($BaselineReport -or $CandidateReport) {
  if (-not ($BaselineReport -and $CandidateReport)) {
    throw "Both -BaselineReport and -CandidateReport must be provided for A/B diff mode."
  }
  Invoke-AbGate -BaselinePath $BaselineReport -CandidatePath $CandidateReport -ThresholdMs $MaxP95RegressionMs -AllowEqual $AllowEqualInsertionRate.IsPresent -OutDir $OutputDir
}

if (-not $PhrasesPath) {
  $PhrasesPath = Join-Path $PSScriptRoot "fixtures\pt-br-30-phrases.json"
}
if (-not (Test-Path -LiteralPath $PhrasesPath)) {
  throw "Phrases fixture not found: $PhrasesPath"
}

if (-not $TelemetryPath) {
  $localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME ".local/share" }
  $TelemetryPath = Join-Path $localAppData "Coucou\Flow\dictation-telemetry.jsonl"
}

$fixture = Get-Content -Raw -LiteralPath $PhrasesPath -Encoding UTF8 | ConvertFrom-Json
$phrases = @($fixture.phrases)
if ($phrases.Count -ne 30) {
  throw "Expected exactly 30 phrases in $PhrasesPath, got $($phrases.Count)."
}

$resolvedVersion = Resolve-AppVersion -ExplicitVersion $AppVersion -UseInstalled $Installed.IsPresent
$preloadedResponses = $null
if ($ResponsesPath) {
  if (-not (Test-Path -LiteralPath $ResponsesPath)) {
    throw "Responses file not found: $ResponsesPath"
  }
  $preloadedResponses = @{}
  foreach ($r in (Get-Content -Raw -LiteralPath $ResponsesPath -Encoding UTF8 | ConvertFrom-Json)) {
    $preloadedResponses[[string]$r.phrase_id] = $r
  }
}

Write-Host "=== Bateria de Validacao de Ditado PT-BR (30 frases) ===" -ForegroundColor Cyan
Write-Host "Build: $BuildLabel | Versao: $resolvedVersion | Motor: $EngineProfile | Maquina: $MachineLabel"
Write-Host "Telemetria: $TelemetryPath"
Write-Host ""

$seenIds = New-Object 'System.Collections.Generic.HashSet[string]'
if (-not $preloadedResponses) {
  foreach ($ev in (Read-TelemetryEvents -Path $TelemetryPath)) {
    if ($ev.id) { [void]$seenIds.Add([string]$ev.id) }
  }
}

$records = New-Object System.Collections.Generic.List[object]
$index = 0
foreach ($phrase in $phrases) {
  $index++
  $phraseId = [string]$phrase.id
  $target = [string]$phrase.target

  if ($preloadedResponses) {
    $resp = $preloadedResponses[$phraseId]
    if (-not $resp) {
      throw "Missing simulated response for phrase_id '$phraseId' in $ResponsesPath"
    }
    $verified = [bool]$resp.verified_in_field
    $manualCtrlV = [bool]$resp.manual_ctrl_v_needed
    $autoSend = [bool]$resp.auto_sent_message
    $matched = $null
    if ($resp.PSObject.Properties["telemetry_event_id"] -and $resp.telemetry_event_id) {
      $matched = (Read-TelemetryEvents -Path $TelemetryPath) | Where-Object { $_.id -eq $resp.telemetry_event_id } | Select-Object -Last 1
    }
  } else {
    Write-Host "[$index/30] ($target) $phraseId" -ForegroundColor Green
    Write-Host "  Fale: $($phrase.text)"
    $startMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    [void](Read-Host "  Posicione o cursor em '$target', dite segurando Alt, solte e pressione Enter aqui")

    $verified = Read-YesNo -Prompt "  O texto apareceu direto no campo sem Ctrl+V manual?" -DefaultValue $true
    $manualCtrlV = if ($verified) { $false } else { Read-YesNo -Prompt "  Foi necessario usar Ctrl+V manual?" -DefaultValue $false }
    $autoSend = Read-YesNo -Prompt "  A mensagem foi enviada automaticamente (Enter indevido)?" -DefaultValue $false

    $newEvents = @(
      (Read-TelemetryEvents -Path $TelemetryPath) | Where-Object {
        $_.id -and (-not $seenIds.Contains([string]$_.id)) -and ([int64]$_.timestamp_ms -ge ($startMs - 5000))
      }
    )
    foreach ($ev in $newEvents) {
      [void]$seenIds.Add([string]$ev.id)
    }
    $matched = if ($newEvents.Count -gt 0) { $newEvents[$newEvents.Count - 1] } else { $null }
  }

  # Strict privacy: never store phrase text, dictated text, window titles, or clipboard contents.
  $sentByLumen = ($null -ne $matched -and $matched.outcome -eq "inserted_sent")
  $records.Add([ordered]@{
    phrase_id               = $phraseId
    target                  = $target
    verified_in_field       = $verified
    manual_ctrl_v_needed    = $manualCtrlV
    auto_sent_message       = $autoSend
    sent_by_lumen           = $sentByLumen
    telemetry_matched       = ($null -ne $matched)
    telemetry_event_id      = if ($matched) { [string]$matched.id } else { $null }
    telemetry_outcome       = if ($matched) { [string]$matched.outcome } else { "unmatched" }
    telemetry_reason        = if ($matched -and $matched.PSObject.Properties["reason"]) { $matched.reason } else { $null }
    model_warm              = if ($matched) { [bool]$matched.model_warm } else { $null }
    capture_stop_ms         = if ($matched) { [int]$matched.capture_stop_ms } else { $null }
    transcription_ms        = if ($matched) { [int]$matched.transcription_ms } else { $null }
    cleanup_ms              = if ($matched) { [int]$matched.cleanup_ms } else { $null }
    paste_delivery_ms       = if ($matched) { [int]$matched.paste_delivery_ms } else { $null }
    total_post_release_ms   = if ($matched) { [int]$matched.total_post_release_ms } else { $null }
  })
}

$total = $records.Count
$verifiedCount = @($records | Where-Object { $_.verified_in_field }).Count
$sentCount = @($records | Where-Object { $_.sent_by_lumen }).Count
$manualCtrlVCount = @($records | Where-Object { $_.manual_ctrl_v_needed }).Count
$autoSendCount = @($records | Where-Object { $_.auto_sent_message }).Count

$focusFailed = @($records | Where-Object { $_.telemetry_outcome -eq "focus_failed" }).Count
$transcriptionFailed = @($records | Where-Object { $_.telemetry_outcome -eq "transcription_failed" }).Count
$pasteFailed = @($records | Where-Object { $_.telemetry_outcome -eq "paste_failed" }).Count
$cancelledCount = @($records | Where-Object { $_.telemetry_outcome -eq "cancelled" }).Count
$unmatchedCount = @($records | Where-Object { -not $_.telemetry_matched }).Count

$allLat = @($records | Where-Object { $null -ne $_.total_post_release_ms -and $_.telemetry_outcome -ne "cancelled" } | ForEach-Object { [double]$_.total_post_release_ms })
$warmLat = @($records | Where-Object { $null -ne $_.total_post_release_ms -and $_.model_warm -eq $true -and $_.telemetry_outcome -ne "cancelled" } | ForEach-Object { [double]$_.total_post_release_ms })
$coldLat = @($records | Where-Object { $null -ne $_.total_post_release_ms -and $_.model_warm -eq $false -and $_.telemetry_outcome -ne "cancelled" } | ForEach-Object { [double]$_.total_post_release_ms })

$byTarget = [ordered]@{}
foreach ($t in @("chatgpt", "word", "vscode")) {
  $sub = @($records | Where-Object { $_.target -eq $t })
  $subVer = @($sub | Where-Object { $_.verified_in_field }).Count
  $subSent = @($sub | Where-Object { $_.sent_by_lumen }).Count
  $subAuto = @($sub | Where-Object { $_.auto_sent_message }).Count
  $byTarget[$t] = [ordered]@{
    total                 = $sub.Count
    verified_in_field     = $subVer
    sent_by_lumen         = $subSent
    auto_send_count       = $subAuto
    verified_rate_pct     = if ($sub.Count -gt 0) { [Math]::Round(($subVer / $sub.Count) * 100.0, 1) } else { 0.0 }
  }
}

$verifiedRate = [Math]::Round(($verifiedCount / $total) * 100.0, 1)
$sentRate = [Math]::Round(($sentCount / $total) * 100.0, 1)

$report = [ordered]@{
  schema_version   = 1
  generated_at_utc = [DateTimeOffset]::UtcNow.ToString("o")
  build_label      = $BuildLabel
  app_version      = $resolvedVersion
  engine_profile   = $EngineProfile
  machine_label    = $MachineLabel
  battery_id       = [string]$fixture.battery_id
  summary          = [ordered]@{
    total_phrases               = $total
    verified_in_field_count     = $verifiedCount
    verified_insertion_rate_pct = $verifiedRate
    sent_by_lumen_count         = $sentCount
    sent_by_lumen_rate_pct      = $sentRate
    manual_ctrl_v_count         = $manualCtrlVCount
    auto_send_count             = $autoSendCount
    stage_failures              = [ordered]@{
      focus_failed         = $focusFailed
      transcription_failed = $transcriptionFailed
      paste_failed         = $pasteFailed
      cancelled            = $cancelledCount
      unmatched_telemetry  = $unmatchedCount
    }
    latency_ms                  = [ordered]@{
      p50      = Get-Percentile -Values $allLat -Percent 50
      p95      = Get-Percentile -Values $allLat -Percent 95
      warm_p50 = Get-Percentile -Values $warmLat -Percent 50
      warm_p95 = Get-Percentile -Values $warmLat -Percent 95
      cold_p50 = Get-Percentile -Values $coldLat -Percent 50
      cold_p95 = Get-Percentile -Values $coldLat -Percent 95
    }
    by_target                   = $byTarget
  }
  attempts         = $records.ToArray()
}

New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
$stamp = [DateTimeOffset]::UtcNow.ToString("yyyyMMdd-HHmmss")
$safeLabel = ($BuildLabel -replace '[^A-Za-z0-9._-]', '-')
$jsonPath = Join-Path $OutputDir "dictation-battery-$safeLabel-$stamp.json"
$mdPath = Join-Path $OutputDir "dictation-battery-$safeLabel-$stamp.md"

[IO.File]::WriteAllText($jsonPath, ($report | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))

$md = @(
  "# Relatorio de Validacao de Ditado PT-BR ($BuildLabel)"
  ""
  "- **Versao:** $resolvedVersion"
  "- **Motor:** $EngineProfile"
  "- **Maquina:** $MachineLabel"
  "- **Bateria:** $($fixture.battery_id) ($total frases)"
  ""
  "## Resumo"
  ""
  "- **Insercao verificada no campo (sem Ctrl+V manual):** $verifiedCount/$total ($verifiedRate%)"
  "- **Colagem emitida pelo Lumen (`sent_by_lumen`):** $sentCount/$total ($sentRate%)"
  "- **Ctrl+V manual necessario:** $manualCtrlVCount"
  "- **Envios automaticos (Enter indevido):** $autoSendCount"
  "- **Falhas por etapa:** foco=$focusFailed, transcricao=$transcriptionFailed, colagem=$pasteFailed, canceladas=$cancelledCount, sem_telemetria=$unmatchedCount"
  "- **Latencia pos-Alt (ms):** p50=$(Format-OptMs $report.summary.latency_ms.p50), p95=$(Format-OptMs $report.summary.latency_ms.p95) | aquecido p50=$(Format-OptMs $report.summary.latency_ms.warm_p50)/p95=$(Format-OptMs $report.summary.latency_ms.warm_p95) | frio p50=$(Format-OptMs $report.summary.latency_ms.cold_p50)/p95=$(Format-OptMs $report.summary.latency_ms.cold_p95)"
  ""
  "## Por aplicativo"
  ""
  "| Alvo | Verificado no campo | Enviado pelo Lumen | Envios automaticos | Taxa verificada |"
  "|---|---:|---:|---:|---:|"
  "| chatgpt | $($byTarget.chatgpt.verified_in_field)/$($byTarget.chatgpt.total) | $($byTarget.chatgpt.sent_by_lumen)/$($byTarget.chatgpt.total) | $($byTarget.chatgpt.auto_send_count) | $($byTarget.chatgpt.verified_rate_pct)% |"
  "| word | $($byTarget.word.verified_in_field)/$($byTarget.word.total) | $($byTarget.word.sent_by_lumen)/$($byTarget.word.total) | $($byTarget.word.auto_send_count) | $($byTarget.word.verified_rate_pct)% |"
  "| vscode | $($byTarget.vscode.verified_in_field)/$($byTarget.vscode.total) | $($byTarget.vscode.sent_by_lumen)/$($byTarget.vscode.total) | $($byTarget.vscode.auto_send_count) | $($byTarget.vscode.verified_rate_pct)% |"
)
[IO.File]::WriteAllText($mdPath, ($md -join "`n") + "`n", [Text.UTF8Encoding]::new($false))

Write-Output ""
Write-Output "Relatorio salvo:"
Write-Output "  JSON:     $jsonPath"
Write-Output "  Markdown: $mdPath"
