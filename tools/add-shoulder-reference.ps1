[CmdletBinding()]
param(
    [string]$ReferenceSource
)

$ErrorActionPreference = 'Stop'
$branch = 'feature/shoulder-girdle-anatomy'
$relativePath = 'reference-materials/female-base-mesh-base_female.glb'
$expectedSha256 = '7e45ef5ef58d4e6a3aa17ef4078cb5ffb02c3964cef67c393973a6d4c0a8cbf8'
$expectedSize = 4497424

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $repoRoot
try {
    $currentBranch = (& git branch --show-current).Trim()
    if ($LASTEXITCODE -ne 0) {
        throw 'Unable to read the current Git branch.'
    }
    if ($currentBranch -ne $branch) {
        throw "Switch to '$branch' before adding the shoulder reference. Current branch: '$currentBranch'."
    }

    $destination = Join-Path $repoRoot $relativePath
    if ($ReferenceSource) {
        $source = (Resolve-Path -LiteralPath $ReferenceSource).Path
        if ($source -ne $destination) {
            New-Item -ItemType Directory -Force -Path (Split-Path $destination) | Out-Null
            Copy-Item -LiteralPath $source -Destination $destination -Force
        }
    }

    if (-not (Test-Path -LiteralPath $destination -PathType Leaf)) {
        throw "Reference GLB not found. Pass -ReferenceSource or place it at '$relativePath'."
    }

    $item = Get-Item -LiteralPath $destination
    if ($item.Length -ne $expectedSize) {
        throw "Unexpected reference size: $($item.Length) bytes (expected $expectedSize)."
    }

    $stream = [System.IO.File]::OpenRead($destination)
    try {
        $header = New-Object byte[] 4
        if ($stream.Read($header, 0, 4) -ne 4 -or
            [System.Text.Encoding]::ASCII.GetString($header) -ne 'glTF') {
            throw 'The reference file does not have a valid GLB header.'
        }
    }
    finally {
        $stream.Dispose()
    }

    $actualSha256 = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualSha256 -ne $expectedSha256) {
        throw "Reference SHA-256 mismatch. Expected $expectedSha256; got $actualSha256."
    }

    $existingStaged = @(& git diff --cached --name-only)
    if ($LASTEXITCODE -ne 0) {
        throw 'Unable to inspect the Git index.'
    }
    $otherStaged = @($existingStaged | Where-Object { $_ -and $_ -ne $relativePath })
    if ($otherStaged.Count -gt 0) {
        throw ("Unrelated files are already staged. Commit or unstage them separately first: " +
            ($otherStaged -join ', '))
    }

    & git add -- $relativePath
    if ($LASTEXITCODE -ne 0) {
        throw 'git add failed.'
    }

    & git diff --cached --quiet -- $relativePath
    $hasChanges = ($LASTEXITCODE -ne 0)
    if ($hasChanges) {
        & git commit -m 'Add female base mesh shoulder reference'
        if ($LASTEXITCODE -ne 0) {
            throw 'git commit failed.'
        }
    }
    else {
        Write-Host 'The exact reference file is already committed.'
    }

    & git push origin $branch
    if ($LASTEXITCODE -ne 0) {
        throw 'git push failed. The reference commit remains local; resolve the push error and retry.'
    }

    Write-Host "Reference saved at $relativePath"
    Write-Host "SHA-256: $actualSha256"
}
finally {
    Pop-Location
}
