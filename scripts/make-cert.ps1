# One-time: create the in-house code signing certificate on this PC and export its public part.
#   powershell -ExecutionPolicy Bypass -File scripts\make-cert.ps1 -Publisher "kive"
# The private key stays in this Windows account and cannot be exported, so only this account can sign builds.
# src-tauri\certs\publisher.cer goes into the installer, which makes each PC trust it.
param([Parameter(Mandatory = $true)][string]$Publisher)
$ErrorActionPreference = 'Stop'
$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=$Publisher" -FriendlyName 'PdfEditor code signing' `
    -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy NonExportable -KeyAlgorithm RSA -KeyLength 3072 `
    -HashAlgorithm SHA256 -NotAfter (Get-Date).AddYears(10)
$out = Join-Path $PSScriptRoot '..\src-tauri\certs'
New-Item -ItemType Directory -Force $out | Out-Null
Export-Certificate -Cert $cert -FilePath (Join-Path $out 'publisher.cer') | Out-Null
"Created: $($cert.Subject)  thumbprint $($cert.Thumbprint)  valid until $($cert.NotAfter.ToString('yyyy-MM-dd'))"
