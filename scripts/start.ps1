param(
    [switch]$Build,
    [switch]$Check
)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$composeArguments = @('compose', '--project-directory', $projectRoot, '-f', (Join-Path $projectRoot 'compose.yaml'))
& docker @composeArguments config --quiet
if ($LASTEXITCODE -ne 0) { throw "Invalid Compose configuration." }
if ($Check) {
    Write-Output "Compose configuration is valid. No services changed."
    return
}

$startArguments = @('up', '-d')
if ($Build) { $startArguments += '--build' }
& docker @composeArguments @startArguments
if ($LASTEXITCODE -ne 0) { throw "Cannot start yaneMedia." }
Write-Output "yaneMedia started. Existing database, assets and Docker volumes were preserved."
