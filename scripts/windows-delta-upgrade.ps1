$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Test-SafeRelativePath([string]$rel) {
    if ([string]::IsNullOrWhiteSpace($rel)) { return $false }
    if ($rel.StartsWith('/') -or $rel.StartsWith('\') -or $rel.Contains(':')) { return $false }
    foreach ($part in ($rel -split '[/\\]')) {
        if ($part -eq '' -or $part -eq '.' -or $part -eq '..') { return $false }
    }
    return $true
}

function Resolve-InstallFile([string]$rel) {
    if (-not (Test-SafeRelativePath $rel)) {
        throw "Unsafe relative path: $rel"
    }
    $root = [IO.Path]::GetFullPath($env:IC_WINDOWS_UPGRADE_INSTALL).TrimEnd('\', '/')
    $full = [IO.Path]::GetFullPath((Join-Path $root ($rel.Replace('/', '\'))))
    if (-not $full.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Path escapes installation root: $rel"
    }
    return $full
}

function Get-Sha256([string]$absolutePath) {
    $file = [IO.File]::OpenRead($absolutePath)
    try {
        $sha256 = [Security.Cryptography.SHA256]::Create()
        try {
            return [BitConverter]::ToString($sha256.ComputeHash($file)).Replace('-', '').ToLowerInvariant()
        } finally {
            $sha256.Dispose()
        }
    } finally {
        $file.Dispose()
    }
}

function Confirm-InstalledFiles($files) {
    foreach ($file in $files) {
        $absolutePath = Resolve-InstallFile $file.path
        $localFile = Get-Item -LiteralPath $absolutePath -ErrorAction SilentlyContinue
        if (-not $localFile -or $localFile.PSIsContainer) {
            [Console]::WriteLine("Missing baseline/target file: $($file.path)")
            return $false
        }
        if ($null -ne $file.size -and $localFile.Length -ne [long]$file.size) {
            [Console]::WriteLine("Size mismatch for $($file.path): local=$($localFile.Length) expected=$($file.size)")
            return $false
        }
        if ($file.sha256) {
            $actual = Get-Sha256 $absolutePath
            if ($actual -ne $file.sha256.ToLowerInvariant()) {
                [Console]::WriteLine("SHA-256 mismatch for $($file.path)")
                return $false
            }
        }
    }
    return $true
}

function Wait-TargetAppExit([string]$targetExe, [int]$timeoutMs = 15000) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
        $running = @()
        foreach ($proc in (Get-Process -Name 'infinite-canvas' -ErrorAction SilentlyContinue)) {
            try {
                if ($proc.MainModule.FileName -ieq $targetExe) {
                    $running += $proc
                }
            } catch {
                # 进程正在退出或权限不可读时稍后复查
            }
        }
        if ($running.Count -eq 0) {
            return
        }
        Start-Sleep -Milliseconds 250
    }
    throw "Target application is still running after ${timeoutMs}ms: $targetExe"
}

function Move-WithRetry([string]$from, [string]$to, [int]$maxAttempts = 20) {
    for ($i = 1; $i -le $maxAttempts; $i++) {
        try {
            if ([IO.File]::Exists($to)) {
                [IO.File]::Delete($to)
            }
            [IO.File]::Move($from, $to)
            return
        } catch {
            if ($i -eq $maxAttempts) { throw }
            Start-Sleep -Milliseconds 250
        }
    }
}

function Update-UninstallRegistry() {
    $product = $env:IC_WINDOWS_UPGRADE_PRODUCT
    $version = $env:IC_WINDOWS_UPGRADE_VERSION
    $estimatedKb = 0
    [void][int]::TryParse($env:IC_WINDOWS_UPGRADE_ESTIMATED_KB, [ref]$estimatedKb)
    if ([string]::IsNullOrWhiteSpace($product) -or [string]::IsNullOrWhiteSpace($version)) { return }
    $regPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$product"
    if (Test-Path -LiteralPath $regPath) {
        Set-ItemProperty -LiteralPath $regPath -Name 'DisplayVersion' -Value $version -ErrorAction SilentlyContinue
        if ($estimatedKb -gt 0) {
            Set-ItemProperty -LiteralPath $regPath -Name 'EstimatedSize' -Value $estimatedKb -Type DWord -ErrorAction SilentlyContinue
        }
    }
}

function Apply-DeltaPatch($manifest) {
    $work = $env:IC_WINDOWS_UPGRADE_WORK
    $installRoot = [IO.Path]::GetFullPath($env:IC_WINDOWS_UPGRADE_INSTALL).TrimEnd('\', '/')
    $hpatchz = Join-Path $work 'hpatchz.exe'
    $patchFile = Join-Path $work 'patch.hdiff'
    if (-not (Test-Path -LiteralPath $hpatchz) -or -not (Test-Path -LiteralPath $patchFile)) {
        throw 'Missing hpatchz.exe or patch.hdiff in work directory.'
    }
    if ($manifest.patch.sha256 -and (Get-Sha256 $patchFile) -ne $manifest.patch.sha256.ToLowerInvariant()) {
        throw 'Embedded patch.hdiff SHA-256 mismatch.'
    }

    $exeRel = $manifest.binary.path
    $exePath = Resolve-InstallFile $exeRel
    $stageDir = Join-Path $installRoot '.ic-upgrade-stage'
    if (Test-Path -LiteralPath $stageDir) {
        Remove-Item -LiteralPath $stageDir -Recurse -Force
    }
    [void][IO.Directory]::CreateDirectory($stageDir)

    $backups = New-Object System.Collections.Generic.List[object]
    $addedPaths = New-Object System.Collections.Generic.List[string]
    try {
        # 1. 在同卷暂存目录执行 HDiffPatch（固定 64MB 缓存上限，兼顾速度与低内存）
        $stagedExe = Join-Path $stageDir 'infinite-canvas.exe'
        $proc = Start-Process -FilePath $hpatchz -ArgumentList @(
            '-f', '-s-64m', $exePath, $patchFile, $stagedExe
        ) -NoNewWindow -Wait -PassThru
        if ($proc.ExitCode -ne 0) {
            throw "hpatchz failed with exit code $($proc.ExitCode)"
        }
        $stagedInfo = [IO.FileInfo]::new($stagedExe)
        if ($stagedInfo.Length -ne [long]$manifest.binary.targetSize -or
            (Get-Sha256 $stagedExe) -ne $manifest.binary.targetSha256.ToLowerInvariant()) {
            throw 'Patched executable failed SHA-256 or size verification.'
        }

        # 2. 预检所有新增/替换小文件（payload）
        $payloadDir = Join-Path $work 'payload'
        $payloadEntries = @()
        if ($manifest.files) {
            foreach ($entry in $manifest.files) {
                $src = Join-Path $payloadDir ($entry.path.Replace('/', '\'))
                if (-not (Test-Path -LiteralPath $src)) {
                    throw "Missing payload file: $($entry.path)"
                }
                $srcInfo = [IO.FileInfo]::new($src)
                if ($srcInfo.Length -ne [long]$entry.size -or
                    (Get-Sha256 $src) -ne $entry.sha256.ToLowerInvariant()) {
                    throw "Payload file verification failed: $($entry.path)"
                }
                $stagedFile = Join-Path $stageDir ($entry.path.Replace('/', '\'))
                [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($stagedFile))
                [IO.File]::Copy($src, $stagedFile, $true)
                $payloadEntries += [PSCustomObject]@{
                    Staged = $stagedFile
                    Target = Resolve-InstallFile $entry.path
                }
            }
        }

        # 3. 等待旧版主程序退出并释放文件锁
        Wait-TargetAppExit $exePath 15000

        # 4. 同卷原子替换（异常时自动回滚所有备份）
        $exeBak = "$exePath.ic-bak"
        Move-WithRetry $exePath $exeBak
        $backups.Add([PSCustomObject]@{ Original = $exePath; Backup = $exeBak })
        Move-WithRetry $stagedExe $exePath

        foreach ($item in $payloadEntries) {
            $parent = [IO.Path]::GetDirectoryName($item.Target)
            if (-not [IO.Directory]::Exists($parent)) {
                [void][IO.Directory]::CreateDirectory($parent)
            }
            if ([IO.File]::Exists($item.Target)) {
                $bak = "$($item.Target).ic-bak"
                Move-WithRetry $item.Target $bak
                $backups.Add([PSCustomObject]@{ Original = $item.Target; Backup = $bak })
            } else {
                $addedPaths.Add($item.Target)
            }
            Move-WithRetry $item.Staged $item.Target
        }

        if ($manifest.removed) {
            foreach ($rel in $manifest.removed) {
                $remPath = Resolve-InstallFile $rel
                if ([IO.File]::Exists($remPath)) {
                    $bak = "$remPath.ic-bak"
                    Move-WithRetry $remPath $bak
                    $backups.Add([PSCustomObject]@{ Original = $remPath; Backup = $bak })
                }
            }
        }

        # 5. 替换全部完成后清理备份与暂存目录，并刷新卸载注册表版本
        foreach ($b in $backups) {
            if ([IO.File]::Exists($b.Backup)) {
                [IO.File]::Delete($b.Backup)
            }
        }
        if (Test-Path -LiteralPath $stageDir) {
            Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
        }
        Update-UninstallRegistry
        [Console]::WriteLine('Delta patch applied and verified successfully.')
    } catch {
        [Console]::WriteLine("Delta apply error, rolling back: $($_.Exception.Message)")
        for ($i = $addedPaths.Count - 1; $i -ge 0; $i--) {
            if ([IO.File]::Exists($addedPaths[$i])) {
                try { [IO.File]::Delete($addedPaths[$i]) } catch {}
            }
        }
        for ($i = $backups.Count - 1; $i -ge 0; $i--) {
            $b = $backups[$i]
            if ([IO.File]::Exists($b.Backup)) {
                try { Move-WithRetry $b.Backup $b.Original 10 } catch {}
            }
        }
        if (Test-Path -LiteralPath $stageDir) {
            Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
        }
        throw
    }
}

function Test-AllowedFallbackHost([uri]$uri, [string[]]$allowedHosts) {
    if ($uri.Scheme -ne 'https') { return $false }
    $h = $uri.Host.ToLowerInvariant()
    if ($h -eq 'github.com' -or $h -eq 'githubusercontent.com' -or $h.EndsWith('.githubusercontent.com')) {
        return $true
    }
    foreach ($allowed in $allowedHosts) {
        if ($h -eq $allowed.ToLowerInvariant()) { return $true }
    }
    return $false
}

function Resolve-RedirectedResponse([uri]$initialUri, [long]$offset, [string[]]$allowedHosts) {
    $current = $initialUri
    for ($hop = 0; $hop -le 5; $hop++) {
        if (-not (Test-AllowedFallbackHost $current $allowedHosts)) {
            throw "Untrusted fallback redirect host: $($current.Host)"
        }
        $request = [Net.HttpWebRequest]::Create($current)
        $request.AllowAutoRedirect = $false
        $request.Timeout = 30000
        $request.ReadWriteTimeout = 60000
        $request.UserAgent = 'infinite-canvas-windows-updater'
        if ($offset -gt 0) { $request.AddRange($offset) }
        try {
            $response = [Net.HttpWebResponse]$request.GetResponse()
        } catch [Net.WebException] {
            if ($_.Exception.Response) {
                $response = [Net.HttpWebResponse]$_.Exception.Response
            } else {
                throw
            }
        }
        $code = [int]$response.StatusCode
        if ($code -in @(301, 302, 303, 307, 308)) {
            $loc = $response.Headers['Location']
            $response.Dispose()
            if ([string]::IsNullOrWhiteSpace($loc)) {
                throw "Empty redirect Location for HTTP $code"
            }
            $current = [uri]::new($current, $loc)
            continue
        }
        return $response
    }
    throw 'Too many redirects while downloading full installer.'
}

function Copy-FullInstallerFromUrl([string]$url, $source, [string]$destination, [string[]]$allowedHosts) {
    $expectedSize = [long]$source.size
    $offset = if ([IO.File]::Exists($destination)) { [IO.FileInfo]::new($destination).Length } else { 0L }
    if ($offset -gt $expectedSize) {
        [IO.File]::Delete($destination)
        $offset = 0L
    }
    if ($offset -eq $expectedSize) { return }

    $response = Resolve-RedirectedResponse ([uri]$url) $offset $allowedHosts
    try {
        $code = [int]$response.StatusCode
        $fileMode = [IO.FileMode]::Create
        if ($code -eq 206 -and $offset -gt 0) {
            $last = $expectedSize - 1
            $range = $response.Headers['Content-Range']
            if ($range -ne "bytes $offset-$last/$expectedSize") {
                throw "Unexpected Content-Range: $range"
            }
            $fileMode = [IO.FileMode]::Append
        } elseif ($code -eq 200) {
            $offset = 0L
        } else {
            throw "Unexpected HTTP status: $code"
        }
        if ($response.ContentLength -ge 0 -and $response.ContentLength -ne ($expectedSize - $offset)) {
            throw "Unexpected Content-Length: $($response.ContentLength)"
        }
        $inputStream = $response.GetResponseStream()
        $outputStream = [IO.File]::Open($destination, $fileMode, [IO.FileAccess]::Write)
        try {
            $buffer = [byte[]]::new(1MB)
            $received = $offset
            $lastProgress = $offset
            while (($read = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                $received += $read
                if ($received -gt $expectedSize) {
                    throw 'Full installer exceeded expected size.'
                }
                $outputStream.Write($buffer, 0, $read)
                if ($received - $lastProgress -ge 32MB) {
                    [Console]::WriteLine(('{0} / {1} MiB' -f [math]::Floor($received / 1MB), [math]::Ceiling($expectedSize / 1MB)))
                    $lastProgress = $received
                }
            }
            if ($received -ne $expectedSize) {
                throw "Full installer download interrupted at $received / $expectedSize bytes."
            }
        } finally {
            $outputStream.Dispose()
        }
    } finally {
        $response.Dispose()
    }
}

function Receive-FullInstaller($source, [string]$destination) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $urls = @($source.urls)
    if ($urls.Count -eq 0 -and $source.url) { $urls = @($source.url) }
    $allowedHosts = @($urls | ForEach-Object { ([uri]$_).Host })
    $lastError = $null
    foreach ($url in $urls) {
        for ($attempt = 1; $attempt -le 3; $attempt++) {
            try {
                [Console]::WriteLine("Downloading full fallback from $url (attempt $attempt)...")
                Copy-FullInstallerFromUrl $url $source $destination $allowedHosts
                $info = [IO.FileInfo]::new($destination)
                if ($info.Length -ne [long]$source.size -or
                    (Get-Sha256 $destination) -ne $source.sha256.ToLowerInvariant()) {
                    [IO.File]::Delete($destination)
                    throw 'Full installer SHA-256 or size mismatch.'
                }
                return
            } catch {
                $lastError = $_
                [Console]::WriteLine("Fallback attempt failed: $($_.Exception.Message)")
                Start-Sleep -Seconds $attempt
            }
        }
    }
    if ($lastError) { throw $lastError }
    throw 'No full installer fallback URLs configured.'
}

try {
    $manifest = Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $env:IC_WINDOWS_UPGRADE_WORK 'upgrade.json') |
        ConvertFrom-Json
    switch ($env:IC_WINDOWS_UPGRADE_ACTION) {
        'baseline' {
            if (-not (Confirm-InstalledFiles $manifest.baseline)) { exit 2 }
        }
        'apply' {
            Apply-DeltaPatch $manifest
        }
        'target' {
            if (-not (Confirm-InstalledFiles $manifest.target)) { exit 2 }
        }
        'download' {
            Receive-FullInstaller $manifest.full (Join-Path $env:IC_WINDOWS_UPGRADE_WORK 'full.exe')
        }
        default { exit 1 }
    }
    exit 0
} catch {
    [Console]::WriteLine($_.Exception.Message)
    exit 1
}
