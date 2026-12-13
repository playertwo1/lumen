# Baixa o Agent Desktop 1.4.1 (Apache-2.0, github.com/vercel-labs/agent-desktop) para o instalador do Lumen.
#
# Deixa, em windows/target/release/:
#   agent-desktop.exe              o programa (vai para o instalador pelo tauri.windows.conf.json)
#   agent-desktop-LICENSE.txt      a licenca Apache-2.0 do upstream (vai para licenses/ no instalador)
#
# Idempotente: se o executavel e a licenca ja batem com os SHA-256 esperados, nada e baixado de novo.
# O pacote, o .exe extraido e a licenca so sao aceitos com os SHA-256 abaixo; se diferirem, o arquivo e apagado.
# Pode ser chamado da raiz do repositorio ou de windows/: os caminhos saem de $PSScriptRoot.

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Versao = '1.4.1'
$Sha256Esperado = '6eedf935ad62b73bd8fe2ce029d870694455f9a0b26bc5a548d4e0eebf8a0f7d'
$Sha256ExeEsperado = '48a53a92809ea506985ae67d3961327474670964899307e0657ca65ae811192c'
$Sha256LicencaEsperado = 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30'
$Pacote = "agent-desktop-v$Versao-x86_64-pc-windows-msvc.tar.gz"
$UrlPacote = "https://github.com/vercel-labs/agent-desktop/releases/download/v$Versao/$Pacote"
$UrlLicenca = "https://raw.githubusercontent.com/vercel-labs/agent-desktop/v$Versao/LICENSE"

$Destino = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\target\release'))
$Exe = Join-Path $Destino 'agent-desktop.exe'
$Licenca = Join-Path $Destino 'agent-desktop-LICENSE.txt'

function Test-Sha256([string]$Caminho, [string]$Esperado) {
  if (-not (Test-Path -LiteralPath $Caminho -PathType Leaf)) { return $false }
  $hash = (Get-FileHash -LiteralPath $Caminho -Algorithm SHA256).Hash.ToLowerInvariant()
  return $hash -eq $Esperado
}

function Get-VersaoDoExe([string]$Caminho) {
  if (-not (Test-Path -LiteralPath $Caminho -PathType Leaf)) { return $null }
  try {
    $resposta = (& $Caminho version 2>$null | Out-String) | ConvertFrom-Json
    return [string]$resposta.data.version
  } catch {
    return $null
  }
}

function Save-Licenca {
  Invoke-WebRequest -Uri $UrlLicenca -OutFile $Licenca -UseBasicParsing
  $hashLicenca = (Get-FileHash -LiteralPath $Licenca -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($hashLicenca -ne $Sha256LicencaEsperado) {
    Remove-Item -LiteralPath $Licenca -Force
    throw "SHA-256 da licenca do agent-desktop diferente do esperado (veio $hashLicenca)"
  }
  $texto = Get-Content -LiteralPath $Licenca -Raw
  if ($texto -notmatch 'Apache License') {
    Remove-Item -LiteralPath $Licenca -Force
    throw "a licenca baixada nao parece Apache-2.0: $UrlLicenca"
  }
}

New-Item -ItemType Directory -Path $Destino -Force | Out-Null

$exeValido = $false
if (Test-Path -LiteralPath $Exe -PathType Leaf) {
  if (Test-Sha256 $Exe $Sha256ExeEsperado) {
    if ((Get-VersaoDoExe $Exe) -eq $Versao) {
      $exeValido = $true
    } else {
      Write-Host "$Exe nao respondeu a versao $Versao; removendo para baixar copia verificada"
      Remove-Item -LiteralPath $Exe -Force
    }
  } else {
    Write-Host "SHA-256 de $Exe diferente do esperado; removendo sem executar para baixar copia verificada"
    Remove-Item -LiteralPath $Exe -Force
  }
}

if ($exeValido) {
  Write-Host "agent-desktop $Versao ja esta em $Exe (SHA-256 verificado)"
} else {
  $trabalho = Join-Path ([IO.Path]::GetTempPath()) ('agent-desktop-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $trabalho | Out-Null
  try {
    $arquivo = Join-Path $trabalho $Pacote
    Write-Host "baixando $UrlPacote"
    Invoke-WebRequest -Uri $UrlPacote -OutFile $arquivo -UseBasicParsing

    $hash = (Get-FileHash -LiteralPath $arquivo -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hash -ne $Sha256Esperado) {
      Remove-Item -LiteralPath $arquivo -Force
      throw "SHA-256 do pacote do agent-desktop diferente do esperado (veio $hash)"
    }

    # O conteudo extraido nao e executado antes de verificar o SHA-256 do .exe.
    $extraido = Join-Path $trabalho 'extraido'
    New-Item -ItemType Directory -Path $extraido | Out-Null
    # O tar do proprio Windows: um tar de outro programa no PATH (o do Git, por exemplo) le "C:" como host.
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    if (-not (Test-Path -LiteralPath $tar -PathType Leaf)) { $tar = 'tar' }
    & $tar -xzf $arquivo -C $extraido
    if ($LASTEXITCODE -ne 0) { throw "tar falhou ao extrair o pacote (codigo $LASTEXITCODE)" }

    $achado = Get-ChildItem -LiteralPath $extraido -Recurse -Filter 'agent-desktop.exe' -File | Select-Object -First 1
    if (-not $achado) { throw 'o pacote nao traz agent-desktop.exe' }

    $hashExe = (Get-FileHash -LiteralPath $achado.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($hashExe -ne $Sha256ExeEsperado) {
      throw "SHA-256 do agent-desktop.exe extraido diferente do esperado (veio $hashExe)"
    }

    Copy-Item -LiteralPath $achado.FullName -Destination $Exe -Force
  } finally {
    Remove-Item -LiteralPath $trabalho -Recurse -Force -ErrorAction SilentlyContinue
  }

  $versaoCopiada = Get-VersaoDoExe $Exe
  if ($versaoCopiada -ne $Versao) {
    Remove-Item -LiteralPath $Exe -Force -ErrorAction SilentlyContinue
    throw "o agent-desktop copiado responde a versao '$versaoCopiada', esperava $Versao"
  }
  Write-Host "agent-desktop $Versao instalado em $Exe"
}

if (Test-Path -LiteralPath $Licenca -PathType Leaf) {
  if (-not (Test-Sha256 $Licenca $Sha256LicencaEsperado)) {
    Write-Host "SHA-256 de $Licenca diferente do esperado; removendo para baixar copia verificada"
    Remove-Item -LiteralPath $Licenca -Force
  }
}

if (-not (Test-Path -LiteralPath $Licenca -PathType Leaf)) {
  Write-Host "baixando a licenca de $UrlLicenca"
  Save-Licenca
}
Write-Host 'pronto'
