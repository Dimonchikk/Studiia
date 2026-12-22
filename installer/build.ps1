# Збирає dist\Studiia-setup.exe: Electron + код + Python з edge-tts + ffmpeg.
# Потрібно: Windows, Node.js 22+, Python 3.12+ (лише для pip), NSIS 3.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$ProgressPreference = 'SilentlyContinue'

$Electron = '45.6.0'
$Packager = '20.3.1'
$Python = '3.12.10'
$FfmpegUrl = 'https://github.com/GyanD/codexffmpeg/releases/download/7.1.1/ffmpeg-7.1.1-full_build.zip'
$FfmpegSha = 'd760e1b3574402ed18b4865851f87d87e73965a982e6453212df8621fed1c508'

$root = Split-Path $PSScriptRoot
$build = Join-Path $root 'build'
$dist = Join-Path $root 'dist'
Remove-Item $build, $dist -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $build, $dist | Out-Null
$version = (Get-Content (Join-Path $root 'app\package.json') -Raw -Encoding utf8 | ConvertFrom-Json).version

Write-Host "== Код $version"
$app = Join-Path $build 'app'
New-Item -ItemType Directory $app | Out-Null
Copy-Item (Join-Path $root 'app\*') $app -Recurse -Exclude node_modules
Push-Location $app
npm ci --omit=dev --no-audit --no-fund
Pop-Location

Write-Host "== Python $Python"
$py = Join-Path $app 'python'
Invoke-WebRequest "https://www.python.org/ftp/python/$Python/python-$Python-embed-amd64.zip" -OutFile "$build\python.zip"
Expand-Archive "$build\python.zip" $py
$sign = Get-AuthenticodeSignature "$py\python.exe"
if ($sign.Status -ne 'Valid' -or $sign.SignerCertificate.Subject -notmatch 'Python Software Foundation') { throw "Python має неправильний підпис: $($sign.Status)" }
Set-Content "$py\python312._pth" "python312.zip`n.`nimport site`npackages`n" -NoNewline -Encoding ascii
python -m pip install --disable-pip-version-check --no-deps --no-compile --only-binary=:all: --platform win_amd64 --python-version 3.12 --target "$py\packages" -r "$PSScriptRoot\python-packages.txt"
Remove-Item "$py\packages\bin" -Recurse -Force -ErrorAction SilentlyContinue

Write-Host '== ffmpeg'
Invoke-WebRequest $FfmpegUrl -OutFile "$build\ffmpeg.zip"
if ((Get-FileHash "$build\ffmpeg.zip" -Algorithm SHA256).Hash -ne $FfmpegSha) { throw 'Архів ffmpeg не той, що очікувався.' }
Expand-Archive "$build\ffmpeg.zip" "$build\ff"
New-Item -ItemType Directory "$app\ffmpeg" | Out-Null
Copy-Item "$build\ff\*\bin\ffmpeg.exe", "$build\ff\*\bin\ffprobe.exe", "$build\ff\*\LICENSE" "$app\ffmpeg"

Write-Host "== Electron $Electron"
npx --yes "@electron/packager@$Packager" $app Studio --platform=win32 --arch=x64 "--electron-version=$Electron" "--app-version=$version" "--icon=$root\app\studio.ico" --win32metadata.CompanyName=Dimonchikk --win32metadata.ProductName=Студія --win32metadata.FileDescription=Студія --no-prune --no-asar "--out=$build\out" --overwrite
$payload = Join-Path $build 'out\Studio-win32-x64'
Copy-Item "$PSScriptRoot\*.txt" $payload -Exclude python-packages.txt
foreach ($f in 'Studio.exe', 'resources\app\src\server.js', 'resources\app\python\packages\edge_tts\__init__.py', 'resources\app\ffmpeg\ffmpeg.exe', 'resources\app\node_modules\@anthropic-ai\sdk\package.json') {
    if (-not (Test-Path (Join-Path $payload $f))) { throw "У збірці немає $f" }
}

# Що саме належить програмі: за цим списком її прибирає інсталятор.
$list = @('!macro RemoveProgramFiles DIR')
foreach ($i in Get-ChildItem $payload -Force) { $list += if ($i.PSIsContainer) { "  RMDir /r `"`${DIR}\$($i.Name)`"" } else { "  Delete `"`${DIR}\$($i.Name)`"" } }
# Файли версій до 2.2.
foreach ($n in 'apply-changes.ps1', 'check-changes.js', 'install-studio.ps1') { $list += "  Delete `"`${DIR}\$n`"" }
$list += '!macroend'
[IO.File]::WriteAllLines("$build\files.nsh", $list, [Text.UTF8Encoding]::new($true))

Write-Host '== Інсталятор (кілька хвилин)'
$nsis = @((Get-Command makensis -ErrorAction SilentlyContinue).Source, "${env:ProgramFiles(x86)}\NSIS\makensis.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $nsis) { throw 'Не знайдено NSIS: choco install nsis' }
& $nsis /V2 /INPUTCHARSET UTF8 "/DVERSION=$version" "/DPAYLOAD=$payload" "/DLIST=$build\files.nsh" "/DOUT=$dist\Studiia-setup.exe" "$PSScriptRoot\studiia.nsi"
$hash = (Get-FileHash "$dist\Studiia-setup.exe" -Algorithm SHA256).Hash.ToLower()
Set-Content "$dist\Studiia-setup.exe.sha256" "$hash  Studiia-setup.exe"
Write-Host ("Готово: {0:N0} МБ, SHA-256 {1}" -f ((Get-Item "$dist\Studiia-setup.exe").Length / 1MB), $hash)
