# Gives a computer of GitHub, which has no sound, a microphone that hears what the computer plays: the virtual cable of
# VB-Audio. Its driver is downloaded from its makers for this walk only; every file has to be the one that was read.
# The way is the one of LABSN/sound-ci-helpers.
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:RUNNER_TEMP 'cable'
New-Item -ItemType Directory -Force $folder | Out-Null
$helpers = 'https://raw.githubusercontent.com/LABSN/sound-ci-helpers/19599c3a177e6420c061a473b5aa63d1bc73c925/windows'
$files = @(
    @{ Name = 'devcon.exe'; From = "$helpers/devcon.exe"; Sha256 = '97cff42f8c0fe4fbdf991273159516bf78090625a933c3983ebd6f62284e329a' }
    @{ Name = 'vbcable.cer'; From = "$helpers/vbcable.cer"; Sha256 = 'db9f6f54a13ef2ede5a8a7ba69dc841dc0711ba77ae7b173dd093e8455a4ed7e' }
    @{ Name = 'cable.zip'; From = 'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip'; Sha256 = 'bc44e8974191a5a2427d6c979e2dab08dbb09925f3f435dfa2f0ba3e45b6eb90' }
)
foreach ($file in $files) {
    $path = Join-Path $folder $file.Name
    curl.exe --fail --silent --show-error --location --retry 3 $file.From --output $path
    if ($LASTEXITCODE -ne 0) { throw "$($file.Name) was not downloaded" }
    $sum = (Get-FileHash $path -Algorithm SHA256).Hash
    if ($sum -ne $file.Sha256) { throw "$($file.Name) is not the file that was read: $sum" }
}
Expand-Archive (Join-Path $folder 'cable.zip') (Join-Path $folder 'driver') -Force

# A student has answered yes when Windows asked; the computers of GitHub answer no to every program.
foreach ($root in 'HKLM:', 'HKCU:') {
    foreach ($key in 'microphone', 'microphone\NonPackaged') {
        $path = "$root\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\$key"
        if (!(Test-Path $path)) { New-Item $path -Force | Out-Null }
        Write-Host "$path was $((Get-ItemProperty $path).Value)"
        Set-ItemProperty $path -Name Value -Value Allow
    }
}

function Test-Cable { @(Get-PnpDevice -Class MEDIA -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains 'VBAudioVACWDM' -and $_.Status -eq 'OK' }).Count -gt 0 }
$devcon = Join-Path $folder 'devcon.exe'
# What is played into the cable comes out of its microphone.
New-Item 'HKLM:\SOFTWARE\VB-Audio\Cable' -Force | Out-Null
Set-ItemProperty 'HKLM:\SOFTWARE\VB-Audio\Cable' -Name VBAudioCableWDM_LoopBack -Value 1 -Type DWord
& certutil.exe -f -addstore TrustedPublisher (Join-Path $folder 'vbcable.cer') | Out-Host
foreach ($driver in 'vbMmeCable64_win10.inf', 'vbMmeCable64_win7.inf') {
    Write-Host "== $driver"
    & $devcon install (Join-Path $folder "driver\$driver") VBAudioVACWDM | Out-Host
    for ($second = 0; $second -lt 20 -and !(Test-Cable); $second++) { Start-Sleep 1 }
    if (Test-Cable) { break }
    Get-PnpDevice -Class MEDIA -ErrorAction SilentlyContinue | Format-List FriendlyName, Status, Problem, HardwareID | Out-Host
    & $devcon remove VBAudioVACWDM | Out-Host
}
foreach ($service in 'AudioEndpointBuilder', 'Audiosrv') { Set-Service $service -StartupType Automatic }
Restart-Service AudioEndpointBuilder -Force
Start-Service Audiosrv

$ends = @()
for ($second = 0; $second -lt 30 -and !($ends -match 'Output'); $second++) {
    Start-Sleep 1
    $ends = @(Get-PnpDevice -Class AudioEndpoint -Status OK -ErrorAction SilentlyContinue | ForEach-Object FriendlyName)
}
Get-Service AudioEndpointBuilder, Audiosrv | Format-Table Name, Status | Out-Host
Write-Host "sound: $($ends -join ' | ')"
if (!($ends -match 'Output')) { throw 'This computer still has no microphone' }
$global:LASTEXITCODE = 0
