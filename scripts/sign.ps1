# Tauri calls this for every file it signs (bundle.windows.signCommand): sign.ps1 <file>
# Uses the certificate made by make-cert.ps1; without one the file is left unsigned and the build goes on.
param([Parameter(Mandatory = $true)][string]$File)
$cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Where-Object FriendlyName -eq 'PdfEditor code signing' |
    Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $cert) { "No signing certificate (run scripts\make-cert.ps1 once): $File left unsigned."; exit 0 }
Set-AuthenticodeSignature $File $cert -HashAlgorithm SHA256 | Out-Null
# Status is UnknownError on a PC that does not trust the certificate yet; the signature itself is there.
if ((Get-AuthenticodeSignature $File).SignerCertificate.Thumbprint -ne $cert.Thumbprint) { "Signing failed: $File"; exit 1 }
"Signed: $File"
