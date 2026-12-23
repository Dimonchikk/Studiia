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
$out = & "$app\ffmpeg\ffmpeg.exe" -version
$out[0]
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

# Монтаж: вертикальне відео із субтитрами, папка з апострофом у назві.
$env:ELECTRON_RUN_AS_NODE = '1'
& "$dir\Studio.exe" "$PSScriptRoot\test-montage.js" $app (Join-Path $env:RUNNER_TEMP 'montage') | Out-String | Write-Host
$code = $LASTEXITCODE
Remove-Item Env:ELECTRON_RUN_AS_NODE
Check ($code -eq 0) 'вертикальне відео 1080x1920 із субтитрами, один mp3, свій шрифт'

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
# Інша папка. У ній уже лежить чужий файл, тому програма має зробити собі окрему всередині.
$mine = Join-Path $env:RUNNER_TEMP 'Мої файли'
New-Item -ItemType Directory $mine | Out-Null
Set-Content "$mine\чуже.txt" 'x'
Check ((Start-Process $setup "/S /D=$mine" -Wait -PassThru).ExitCode -eq 0) 'встановлення у вибрану папку'
$old = $dir
$dir = "$mine\Студія"
Check (Test-Path "$dir\Studio.exe") "програма у вибраній папці: $dir"
Check (-not (Test-Path $old)) 'зі старої папки програму прибрано'
Set-Content "$dir\чуже.txt" 'x'
Check ((Install) -eq 0) 'оновлення без вибору папки'
Check ((Test-Path "$dir\Studio.exe") -and -not (Test-Path $old)) 'оновлення пішло туди, де програма стоїть'
Check ((Test-Path "$dir\чуже.txt") -and -not (Test-Path "$dir.old")) 'чужий файл у папці програми вцілів'
Start-Process "$dir\uninstall.exe" "/S _?=$dir" -Wait
Check (-not (Test-Path "$dir\Studio.exe")) 'видалення'
Check ((Test-Path "$dir\чуже.txt") -and (Test-Path "$mine\чуже.txt")) 'чужі файли не зачеплено'
Check (-not (Test-Path $key)) 'запис у «Програмах» прибрано'
Check (Test-Path "$docs\test-keep.txt") 'Документи не зачеплено'

# Кнопка «Видалити Студію» з усіма галочками.
$dir = $old
Check ((Install) -eq 0) 'встановлення знову'
$claude = Join-Path $env:APPDATA 'Claude'
New-Item -ItemType Directory -Force $claude | Out-Null
Set-Content "$claude\claude_desktop_config.json" '{"mcpServers":{"inshe":{"command":"x"},"studiia":{"command":"C:\\stara\\Studio.exe"}}}'
$works = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Студія'
New-Item -ItemType Directory -Force "$works\Озвучка\Проба" | Out-Null
Set-Content "$docs\.env" 'TEST=1'
Start-Process "$dir\Studio.exe"
$url = Get-StudioUrl
Check $url 'програма відкрилася'
$std = (Invoke-RestMethod "$url/api/state").standards
Check (($std.video.format -eq 'horizontal') -and ($std.video.layout -eq 'full') -and ($std.images.numbers -eq 'one') -and ($std.video.voice -eq 'uk-UA-OstapNeural')) 'стандартні налаштування після встановлення'
Check ((Get-Content "$docs\studio.log" -Raw -Encoding utf8) -notmatch 'Помилка') 'у журналі програми немає помилок'
$h = @{ 'x-studio' = '1' }
Start-Sleep 2
Check ((Get-Content "$claude\claude_desktop_config.json" -Raw) -notmatch 'stara') 'старе підключення Claude отримало новий шлях'
Invoke-RestMethod "$url/api/uninstall" | ConvertTo-Json -Compress
Invoke-RestMethod "$url/api/uninstall" -Method Post -Headers $h -ContentType 'application/json' -Body '{"data":true,"works":true}' | Out-Null
foreach ($i in 1..60) { if (-not (Test-Path $key)) { break }; Start-Sleep 1 }
Start-Sleep 3
if (Test-Path $docs) { Get-ChildItem $docs -Force -Recurse | Select-Object -First 20 FullName }
Check (-not (Test-Path $key)) 'кнопка: запис у «Програмах» прибрано'
Check (-not (Test-Path $dir)) 'кнопка: програму прибрано'
Check (-not (Test-Path $docs)) 'кнопка: ключі й проєкти прибрано'
Check (-not (Test-Path $works)) 'кнопка: готові роботи прибрано'
Check (-not (Test-Path (Join-Path $env:APPDATA 'Студія'))) 'кнопка: кеш прибрано'
Check (-not (Test-Path (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Студія.lnk'))) 'кнопка: ярлик прибрано'
$config = Get-Content "$claude\claude_desktop_config.json" -Raw
Check (($config -notmatch 'studiia') -and ($config -match 'inshe')) 'кнопка: у Claude лишилося тільки чуже'
Get-Process | Where-Object { $_.MainWindowTitle -like 'Студія*' } | Stop-Process -Force
