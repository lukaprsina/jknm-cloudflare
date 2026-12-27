# Windows version of backup-db.sh: backs up the Supabase Postgres DB to
# <backup_dir>\jknm_<timestamp>.dump (pg_dump custom format, -Fc) and verifies
# the archive is readable. Needs PowerShell 7.4 and the PostgreSQL client tools:
# winget install PostgreSQL.PostgreSQL.17
#
# Usage: scripts\backup-db.ps1 [env_file]
#   env_file    defaults to .env.prod-ref (reads only its DATABASE_URL line)
#   BACKUP_DIR  defaults to ~\.backups\jknm (keep it outside the repo: the dump
#               contains session tokens and OAuth tokens)
#
# pg_dump sets session-level state, which leaks between clients on Supabase's
# transaction pooler (port 6543). A :6543 URL is rewritten to the session
# pooler on :5432 of the same host.
#requires -Version 7.4
param([string]$env_file = (Join-Path $PSScriptRoot '..' '.env.prod-ref'))

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

# The installer does not put the tools on PATH.
if (-not (Get-Command pg_dump -ErrorAction Ignore)) {
  $env:PATH += ";$env:ProgramFiles\PostgreSQL\17\bin"
}

$line = Get-Content $env_file | Where-Object { $_ -cmatch '^DATABASE_URL=' } | Select-Object -First 1
if (-not $line) { throw "DATABASE_URL not found in $env_file" }
$db_url = $line.Substring('DATABASE_URL='.Length).Trim('"').
  Replace('pooler.supabase.com:6543', 'pooler.supabase.com:5432')

$backup_dir = $env:BACKUP_DIR ? $env:BACKUP_DIR : (Join-Path $HOME '.backups' 'jknm')
New-Item -ItemType Directory -Force $backup_dir | Out-Null
$out_file = Join-Path $backup_dir "jknm_$(Get-Date -Format yyyyMMdd_HHmmss).dump"

Write-Output "Backing up to $out_file"
pg_dump $db_url -Fc -f $out_file

# A truncated or corrupt archive fails here.
$entries = @(pg_restore --list $out_file | Select-String 'TABLE DATA').Count
$size = '{0:N1} MB' -f ((Get-Item $out_file).Length / 1MB)
Write-Output "Backup complete: $out_file ($size, $entries tables with data)"
