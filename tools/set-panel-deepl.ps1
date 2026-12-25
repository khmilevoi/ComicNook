#requires -Version 7.3
# Run after the first deployment. -StoreOnly stages the file without applying it.
[CmdletBinding()]
param([switch]$StoreOnly, [switch]$Rotate)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
if ($env:PI_AGENT_URL) { throw 'Отключите PI_AGENT_URL. Ключ можно отправить только через SSH-профиль home.' }
$rpi = (Get-Command rpi -CommandType Application -ErrorAction Stop).Source
$root = Split-Path -Parent $PSScriptRoot
$config = Get-Content -Raw -LiteralPath (Join-Path $root 'rpi.toml')
if ($config -notmatch '(?m)^\[project\]\s+name = "panel"\s*$' -or
    $config -notmatch '(?m)^\[secrets\]\s+files = \["\.secrets/deepl\.key"\]\s+file_mode = "0640"\s*$') {
    throw 'Проверьте проект panel и настройки файла DeepL в rpi.toml.'
}
if (Test-Path -LiteralPath (Join-Path $root '.secrets/deepl.key')) {
    throw 'Локальный файл .secrets/deepl.key уже существует. Он оставлен без изменений.'
}

# rpi 0.28 replaces the entire project bundle. --merge works only for groups.
# Fail closed if there are other entries, layers or an unknown CLI format.
function Test-PanelSecretBundle {
    $lines = @(& $rpi secrets ls --server home 2>$null)
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось проверить секреты panel на home.' }
    $output = (($lines -join "`n") -replace '\x1b\[[0-9;]*m','') -replace '(?m)^[>▸●*] ',''
    if ($output -ceq "no secrets stored for project 'panel'") { return $false }
    if ($output -cmatch "^file mode: 0640`neffective secrets for 'panel':`n  \.secrets/deepl\.key  <- key$") { return $true }
    throw 'Неизвестный состав пакета секретов panel. Отправка отменена, чтобы сохранить существующие данные.'
}

# An isolated project avoids rpi implicitly reading a local .env. The minimal
# manifest cannot declare any other secret file, group or environment.
$temp = [System.IO.Directory]::CreateTempSubdirectory('panel-deepl-')
$manifest = Join-Path $temp.FullName 'rpi.toml'
$folder = Join-Path $temp.FullName '.secrets'
$path = Join-Path $folder 'deepl.key'
$created = $false
$entered = $false
try {
    if ($IsWindows) {
        $acl = Get-Acl -LiteralPath $temp.FullName
        $acl.SetAccessRuleProtection($true,$false)
        $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(
            [System.Security.Principal.WindowsIdentity]::GetCurrent().User,
            'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
        Set-Acl -LiteralPath $temp.FullName -AclObject $acl
    }
    @'
schema = 1
[project]
name = "panel"
[source]
repo = "/var/tmp/panel-rpi-source/panel.bundle"
branch = "main"
[ingress]
service = "web"
port = 80
expose = "private"
[secrets]
files = [".secrets/deepl.key"]
file_mode = "0640"
'@ | Set-Content -LiteralPath $manifest -Encoding utf8NoBOM
    Push-Location -LiteralPath $temp.FullName
    $entered = $true
    $exists = Test-PanelSecretBundle
    if ($exists -and !$Rotate) {
        throw 'Агент уже хранит файл ключа DeepL для panel. Повторной отправки не было. Это не подтверждает применение ключа. Используйте -Rotate только для замены ключа.'
    }
    if (!$exists -and $Rotate) { throw 'На плате пока нет ключа для замены. Запустите без -Rotate.' }
    $secret = Read-Host 'Ключ DeepL API' -AsSecureString
    try {
        if ($secret.Length -lt 1 -or $secret.Length -gt 1024) { throw 'Недопустимая длина ключа.' }
        if ((Test-PanelSecretBundle) -ne $exists) { throw 'Состав секретов изменился. Отправка отменена.' }
        $null = [System.IO.Directory]::CreateDirectory($folder)
        $stream = [System.IO.File]::Open($path,'CreateNew','Write','Read')
        $created = $true
        try {
            $ptr = [Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($secret)
            try {
                for ($i=0; $i -lt $secret.Length; $i++) {
                    $value = [Runtime.InteropServices.Marshal]::ReadInt16($ptr,2*$i)
                    if ($value -lt 33 -or $value -gt 126) { throw 'Ключ содержит пробелы или недопустимые символы.' }
                    $stream.WriteByte($value)
                }
                $stream.Flush()
            } finally { [Runtime.InteropServices.Marshal]::ZeroFreeGlobalAllocUnicode($ptr) }
        } finally { $stream.Dispose() }
    } finally { $secret.Dispose() }
    $arguments = @('secrets','push','--server','home')
    if (!$StoreOnly) { $arguments += '--apply' }
    # rpi saves the bundle before applying it. A nonzero exit can mean that
    # only the second step failed. Never retry a write to diagnose this.
    $pushed = $false
    try {
        $null = & $rpi @arguments 2>$null
        $pushed = $LASTEXITCODE -eq 0
    } catch { $pushed = $false }
    $stored = $null
    try { $stored = Test-PanelSecretBundle } catch { $stored = $null }
    if (!$pushed -or !$stored) {
        $result = if ($null -eq $stored) {
            'После отправки не удалось проверить состав пакета секретов panel.'
        } elseif (!$stored) {
            'После отправки агент не показывает сохранённого файла ключа DeepL.'
        } elseif ($exists) {
            'Файл ключа DeepL по-прежнему есть у агента. По имени файла нельзя подтвердить замену ключа.'
        } else {
            'До отправки файла ключа DeepL не было. Теперь агент показывает его среди сохранённых секретов panel.'
        }
        if (!$StoreOnly) { $result += ' Применение ключа к работающему Panel не подтверждено.' }
        throw "$result Не повторяйте отправку автоматически. Проверьте rpi secrets ls --server home и rpi ls --server home."
    }
} finally {
    if ($entered) { Pop-Location }
    if ($created) { [System.IO.File]::Delete($path) }
    if ([System.IO.Directory]::Exists($folder)) { [System.IO.Directory]::Delete($folder) }
    [System.IO.File]::Delete($manifest)
    $temp.Delete()
}
if ($StoreOnly) { Write-Host 'Ключ сохранён для следующего развёртывания Panel.' }
else { Write-Host 'Ключ сохранён и применён к Panel.' }
