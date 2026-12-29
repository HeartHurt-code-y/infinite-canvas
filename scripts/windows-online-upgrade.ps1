$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Get-Sha256($absolutePath) {
    $file = [IO.File]::OpenRead($absolutePath)
    try {
        $sha256 = [Security.Cryptography.SHA256]::Create()
        try {
            return [BitConverter]::ToString($sha256.ComputeHash($file)).Replace('-', '')
        } finally {
            $sha256.Dispose()
        }
    } finally {
        $file.Dispose()
    }
}

function Confirm-InstalledFiles($files) {
    foreach ($file in $files) {
        $absolutePath = Join-Path $env:IC_WINDOWS_UPGRADE_INSTALL $file.path
        $localFile = Get-Item -LiteralPath $absolutePath -ErrorAction SilentlyContinue
        if (-not $localFile -or $localFile.PSIsContainer) {
            return $false
        }
        if ($null -ne $file.size -and $localFile.Length -ne $file.size) {
            return $false
        }
        if ($file.sha256 -and (Get-Sha256 $absolutePath) -ne $file.sha256) {
            return $false
        }
    }
    return $true
}

function Copy-FullInstaller($source, $destination) {
    $offset = if ([IO.File]::Exists($destination)) { [IO.FileInfo]::new($destination).Length } else { 0L }
    if ($offset -eq $source.size) { return }

    $request = [Net.HttpWebRequest]::Create([uri]$source.url)
    $request.AllowAutoRedirect = $false
    $request.Timeout = 30000
    $request.ReadWriteTimeout = 30000
    if ($offset -gt 0) { $request.AddRange([long]$offset) }
    $response = $request.GetResponse()
    try {
        $fileMode = [IO.FileMode]::Create
        if ($response.StatusCode -eq 206 -and $offset -gt 0) {
            $last = $source.size - 1
            if ($response.Headers['Content-Range'] -ne "bytes $offset-$last/$($source.size)") {
                throw 'Unexpected full installer byte range.'
            }
            $fileMode = [IO.FileMode]::Append
        } elseif ($response.StatusCode -eq 200) {
            $offset = 0L
        } else {
            throw 'Unexpected full installer HTTP status.'
        }
        if ($response.ContentLength -ne ($source.size - $offset)) {
            throw 'Unexpected full installer HTTP response.'
        }
        $inputStream = $response.GetResponseStream()
        $outputStream = [IO.File]::Open($destination, $fileMode, [IO.FileAccess]::Write)
        try {
            $buffer = [byte[]]::new(1MB)
            $received = $offset
            $lastProgress = $offset
            while (($read = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                $received += $read
                if ($received -gt $source.size) {
                    throw 'Full installer exceeded its expected size.'
                }
                $outputStream.Write($buffer, 0, $read)
                if ($received - $lastProgress -ge 64MB) {
                    [Console]::WriteLine(('{0} / {1} MiB' -f [math]::Floor($received / 1MB), [math]::Ceiling($source.size / 1MB)))
                    $lastProgress = $received
                }
            }
            if ($received -ne $source.size) { throw 'Full installer download was interrupted.' }
        } finally {
            $outputStream.Dispose()
        }
    } finally {
        $response.Dispose()
    }
}

function Receive-FullInstaller($source, $destination) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            Copy-FullInstaller $source $destination
            break
        } catch {
            if ($attempt -eq 3) { throw }
            Start-Sleep -Seconds $attempt
        }
    }
    if ([IO.FileInfo]::new($destination).Length -ne $source.size -or (Get-Sha256 $destination) -ne $source.sha256) {
        throw 'Full installer SHA-256 or size mismatch.'
    }
}

try {
    $manifest = Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $env:IC_WINDOWS_UPGRADE_WORK 'upgrade.json') |
        ConvertFrom-Json
    switch ($env:IC_WINDOWS_UPGRADE_ACTION) {
        'baseline' {
            if (-not (Confirm-InstalledFiles $manifest.baseline)) { exit 2 }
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
