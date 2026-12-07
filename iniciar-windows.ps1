param([switch]$PrepararAcesso)

$ErrorActionPreference = 'Stop'
$nodeCommand = Get-Command node -ErrorAction Stop
$tailscaleCommand = Get-Command tailscale -ErrorAction Stop
for ($attempt = 0; $attempt -lt 15; $attempt++) {
    $tailnet = & $tailscaleCommand.Source status --json | ConvertFrom-Json
    if ($tailnet.BackendState -eq 'Running' -and $tailnet.Self.DNSName) { break }
    Start-Sleep -Seconds 2
}
if ($tailnet.BackendState -ne 'Running' -or -not $tailnet.Self.DNSName) {
    throw 'O Tailscale precisa estar conectado para iniciar o Em Comum.'
}

$env:PORT = '3101'
$env:APP_ORIGIN = 'https://' + $tailnet.Self.DNSName.TrimEnd('.')
$env:BIND_HOST = '127.0.0.1'
$workingData = Join-Path $env:LOCALAPPDATA 'Em Comum'
$env:DATA_DIR = Join-Path $workingData 'Orcamento'
$serverPath = Join-Path $PSScriptRoot 'server.mjs'
New-Item -ItemType Directory -Path $workingData -Force | Out-Null
$brapiPath = Join-Path $env:DATA_DIR 'brapi.dpapi'
if (-not $env:BRAPI_TOKEN -and (Test-Path -LiteralPath $brapiPath)) {
    try {
        $brapiSecret = Get-Content -LiteralPath $brapiPath | ConvertTo-SecureString
        $env:BRAPI_TOKEN = [pscredential]::new('brapi', $brapiSecret).GetNetworkCredential().Password
    } catch {
        Write-Warning 'Nao foi possivel ler a chave da brapi. As cotacoes manuais continuam disponiveis.'
    }
}

if ($PrepararAcesso) {
    $profile = $tailnet.User.PSObject.Properties[[string]$tailnet.Self.UserID].Value
    if ($profile.LoginName -notmatch '@') {
        throw 'Nao foi possivel identificar o e-mail da conta do Tailscale.'
    }
    $displayName = if ($profile.DisplayName) { $profile.DisplayName } else { 'Administrador' }
    $inviteOutput = & $nodeCommand.Source $serverPath invite-admin $profile.LoginName $displayName
    if ($LASTEXITCODE -ne 0 -or $inviteOutput -notmatch '([A-Za-z0-9_-]{43})$') {
        throw 'Nao foi possivel gerar o convite. Se a conta ja foi ativada, use o processo de recuperacao.'
    }
    $activationPath = Join-Path $env:DATA_DIR 'Primeiro acesso.txt'
    @(
        'Em Comum - primeiro acesso',
        $env:APP_ORIGIN,
        '',
        'Selecione "Tenho um convite" e cole o codigo abaixo. Ele vence em 24 horas.',
        $Matches[1]
    ) | Set-Content -LiteralPath $activationPath -Encoding utf8
    Write-Output 'Convite criado na pasta privada do aplicativo.'
}

$listener = Get-NetTCPConnection -State Listen -LocalPort 3101 -ErrorAction SilentlyContinue
if (-not $listener) {
    Start-Process -FilePath $nodeCommand.Source -ArgumentList 'server.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $workingData 'servidor.log') -RedirectStandardError (Join-Path $workingData 'erros.log') | Out-Null
}
