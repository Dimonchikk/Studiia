# Ставить готовий інсталятор, відкриває програму й перевіряє її. ТІЛЬКИ для чистого комп'ютера (GitHub Actions):
# наприкінці видаляє Студію.
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'Цей тест видаляє встановлену Студію, тому працює лише в GitHub Actions.' }
$setup = Join-Path (Split-Path $PSScriptRoot) 'dist\Studiia-setup.exe'
$dir = Join-Path $env:LOCALAPPDATA 'Programs\Студія'
$docs = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Студія'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Studiia'
function Check($ok, $what) { if (-not $ok) { throw "НЕ ПРОЙШЛО: $what" }; Write-Host "OK  $what" }
function Install { (Start-Process $setup '/S' -Wait -PassThru).ExitCode }

Check ((Install) -eq 0) 'встановлення'
Check (Test-Path "$dir\Studio.exe") 'програма на місці'
Check (Test-Path (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Студія.lnk')) 'ярлик на робочому столі'
Check ((Get-ItemProperty $key).DisplayVersion -eq (Get-Content "$dir\resources\app\package.json" -Raw -Encoding utf8 | ConvertFrom-Json).version) 'запис у «Програмах»'

$app = "$dir\resources\app"
& "$app\ffmpeg\ffmpeg.exe" -hide_banner -version | Select-Object -First 1
Check ($LASTEXITCODE -eq 0) 'ffmpeg запускається'
& "$app\python\python.exe" -I -c "import edge_tts, aiohttp; print('edge-tts', edge_tts.__version__)"
Check ($LASTEXITCODE -eq 0) 'Python з edge-tts запускається'

# Голоси дає сервер Microsoft: якщо він не відповів, це не помилка збірки.
$mp3 = Join-Path $env:RUNNER_TEMP 'voice.mp3'
$text = Join-Path $env:RUNNER_TEMP 'voice.txt'
[IO.File]::WriteAllText($text, 'Старий маяк стояв на самому краю світу.')
Start-Process "$app\python\python.exe" "-I `"$app\src\edge_tts_worker.py`" speak uk-UA-OstapNeural 0 0 `"$mp3`"" -RedirectStandardInput $text -NoNewWindow -Wait
if ((Test-Path $mp3) -and (Get-Item $mp3).Length -gt 5000) {
    $sec = & "$app\ffmpeg\ffprobe.exe" -v error -show_entries format=duration -of csv=p=0 $mp3
    Check ([double]::Parse($sec, [cultureinfo]::InvariantCulture) -gt 1) "справжня озвучка українською, $sec с"
} else { Write-Host '::warning::Microsoft не віддав озвучку, цю перевірку пропущено' }

function Get-StudioUrl {
    foreach ($i in 1..60) {
        $ids = @(Get-Process Studio -ErrorAction SilentlyContinue | ForEach-Object Id)
        foreach ($c in (Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess })) {
            try { $r = Invoke-WebRequest "http://127.0.0.1:$($c.LocalPort)/" -UseBasicParsing -TimeoutSec 5; if ($r.Content -match 'data-section="voice"') { return "http://127.0.0.1:$($c.LocalPort)" } } catch {}
        }
        Start-Sleep 1
    }
}
Start-Process "$dir\Studio.exe"
$url = Get-StudioUrl
if (-not $url) { Get-Content "$docs\studio.log" -ErrorAction SilentlyContinue }
Check $url "програма відкрилася ($url)"
Check ((Install) -ne 0) 'поки Студія відкрита, інсталятор її не чіпає'
Check (Test-Path "$dir\Studio.exe") 'і вона лишається на місці'
Get-Process Studio | Stop-Process -Force
Start-Sleep 3
Set-Content "$docs\test-keep.txt" 'x'
Check ((Install) -eq 0) 'оновлення поверх'
Check (-not (Test-Path "$dir.old")) 'стару версію прибрано'
Start-Process "$dir\uninstall.exe" "/S _?=$dir" -Wait
Check (-not (Test-Path "$dir\Studio.exe")) 'видалення'
Check (-not (Test-Path $key)) 'запис у «Програмах» прибрано'
Check (Test-Path "$docs\test-keep.txt") 'Документи не зачеплено'
