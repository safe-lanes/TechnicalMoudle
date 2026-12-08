# SAIL Form Helper
# Opens one Work Order form from SAIL in Word or Excel on this PC and sends every Save back to SAIL.
#   - started by the "Open / Edit" button in SAIL through the link type  sailform:
#   - "View" in SAIL starts it in view-only mode: the file is fetched once and opened READ-ONLY; nothing is sent back
#   - keeps a copy of the form in the user's own folder only while the form is open, and removes it afterwards
#   - changes no Windows or Office setting; needs no internet, only the SAIL server
# Written for Windows PowerShell 2.0 and later (part of Windows). Version line is read by the installer:
# HelperVersion: 1.1.0
param(
  [string]$Link = '',
  [switch]$NoOpen,                # automated check: do not start Word or Excel
  [int]$IdleExitSeconds = 0       # automated check: stop after this many seconds
)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'SAILFormHelper'
if (-not (Test-Path -LiteralPath $root)) { New-Item -ItemType Directory -Force $root | Out-Null }
$log = Join-Path $root 'helper.log'
function Say($m) {
  $line = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $m
  try { Add-Content -Path $log -Value $line } catch { }
  if ($NoOpen) { Write-Host $line }
}
function Tell($text, $icon) {
  if ($NoOpen) { Say ("MESSAGE: " + $text); return }
  try { (New-Object -ComObject WScript.Shell).Popup($text, 0, 'SAIL Form Helper', $icon) | Out-Null } catch { }
}
function Sha($bytes) {
  $h = [Security.Cryptography.SHA256]::Create()
  try { -join ($h.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') }) } finally { $h.Dispose() }
}
function ReadShared($p) {
  # Word and Excel keep the file open: read it without asking for exclusive access. $null while a save is in progress.
  try {
    $fs = [IO.File]::Open($p, 'Open', 'Read', 'ReadWrite,Delete')
    try { $b = New-Object byte[] $fs.Length; [void]$fs.Read($b, 0, $b.Length); , $b } finally { $fs.Dispose() }
  } catch { $null }
}
function WebResponseOf($err) {
  # A refusal arrives as a WebException, usually wrapped in the exception PowerShell raises for the method call.
  $e = $err.Exception
  while ($e -ne $null) {
    if ($e -is [Net.WebException] -and $e.Response -ne $null) { return $e.Response }
    $e = $e.InnerException
  }
  return $null
}
function ReplyText($err) {
  # The plain-words message SAIL sent with a refusal, if any.
  try {
    $resp = WebResponseOf $err
    if ($resp -eq $null) { return '' }
    $reader = New-Object IO.StreamReader($resp.GetResponseStream())
    $body = $reader.ReadToEnd()
    if ($body -match '"error"\s*:\s*"((?:[^"\\]|\\.)*)"') { return ($matches[1] -replace '\\"', '"') }
    return ''
  } catch { return '' }
}
function ReplyCode($err) { try { $resp = WebResponseOf $err; if ($resp -eq $null) { 0 } else { [int]$resp.StatusCode } } catch { 0 } }
function Call($method, $path, $bodyBytes, $outFile, $extraHeaders) {
  $req = [Net.HttpWebRequest]::Create($script:server + $path)
  $req.Method = $method
  $req.Timeout = 60000
  $req.Headers.Add('X-Form-Session', $script:session)
  if ($script:tenant) { $req.Headers.Add('X-Form-Tenant', $script:tenant) }
  if ($extraHeaders) { foreach ($k in $extraHeaders.Keys) { $req.Headers.Add($k, $extraHeaders[$k]) } }
  if ($bodyBytes -ne $null) {
    $req.ContentType = 'application/octet-stream'
    $req.ContentLength = $bodyBytes.Length
    $s = $req.GetRequestStream(); try { $s.Write($bodyBytes, 0, $bodyBytes.Length) } finally { $s.Dispose() }
  } elseif ($method -eq 'POST') { $req.ContentLength = 0 }
  $resp = $req.GetResponse()
  try {
    $stream = $resp.GetResponseStream()
    if ($outFile) {
      $fs = [IO.File]::Create($outFile)
      try { $buf = New-Object byte[] 65536; while (($n = $stream.Read($buf, 0, $buf.Length)) -gt 0) { $fs.Write($buf, 0, $n) } } finally { $fs.Dispose() }
      return ''
    }
    $reader = New-Object IO.StreamReader($stream); return $reader.ReadToEnd()
  } finally { $resp.Close() }
}

try {
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch { }  # TLS 1.2 where the server uses https
  if (-not $Link) { Tell 'SAIL Form Helper is installed. Use the Open / Edit button on a form in SAIL to start it.' 64; exit 0 }
  # sailform://open?d=<base64url of  server|session|company>
  if ($Link -notmatch '[?&]d=([A-Za-z0-9_\-]+)') { throw 'The link from SAIL is not valid.' }
  $b64 = $matches[1].Replace('-', '+').Replace('_', '/'); while ($b64.Length % 4) { $b64 += '=' }
  $parts = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64)).Split('|')
  if ($parts.Length -lt 2 -or $parts[0] -notmatch '^https?://[A-Za-z0-9\.\-]+(:\d+)?(/[A-Za-z0-9\-_/]*)?$' -or $parts[1] -notmatch '^[0-9a-f]{64}$') { throw 'The link from SAIL is not valid.' }
  $script:server = $parts[0].TrimEnd('/'); $script:session = $parts[1]
  # Only SAIL servers this helper was installed from are trusted: a link from anywhere else is refused, so a web
  # page cannot make this PC fetch and open a file from another server.
  $trusted = @()
  $serversFile = Join-Path $root 'servers.txt'
  if (Test-Path -LiteralPath $serversFile) { $trusted = @(Get-Content -LiteralPath $serversFile | ForEach-Object { $_.Trim().TrimEnd('/') } | Where-Object { $_ }) }
  $known = $false
  foreach ($t in $trusted) { if ([string]::Equals($t, $script:server, [StringComparison]::OrdinalIgnoreCase)) { $known = $true } }
  if (-not $known) {
    Say ("REFUSED: link to a server this helper was not installed from: " + $script:server)
    throw 'This link does not come from the SAIL server this helper was installed from. Install SAIL Form Helper from this SAIL server first.'
  }
  $script:tenant = ''; if ($parts.Length -ge 3) { $script:tenant = $parts[2] }

  # View only (fourth part of the link is "view"): fetch the file once, open it read-only, send nothing back.
  if ($parts.Length -ge 4 -and $parts[3] -eq 'view') {
    $viewRoot = Join-Path $root 'view'
    # Copies shown earlier are removed after 12 hours (a copy still open in Word or Excel is left for next time).
    if (Test-Path -LiteralPath $viewRoot) {
      $limit = (Get-Date).AddHours(-12)
      foreach ($old in @(Get-ChildItem -LiteralPath $viewRoot -Force | Where-Object { $_.LastWriteTime -lt $limit })) {
        try {
          foreach ($f in @(Get-ChildItem -LiteralPath $old.FullName -Force)) { try { $f.IsReadOnly = $false } catch { } }
          Remove-Item -LiteralPath $old.FullName -Recurse -Force
        } catch { }
      }
    }
    $info = Call 'GET' '/form-helper/view' $null $null $null
    if ($info -notmatch '"fileName"\s*:\s*"([^"]+)"') { throw 'SAIL did not say which form to show.' }
    $name = $matches[1]
    if ($name -notmatch '^[A-Za-z0-9 ._()\-]+\.(docx|xlsx)$') { throw 'SAIL sent a file name that cannot be used.' }
    $work = Join-Path $viewRoot $script:session.Substring(0, 12)
    if (-not (Test-Path -LiteralPath $work)) { New-Item -ItemType Directory -Force $work | Out-Null }
    $file = Join-Path $work $name
    if (Test-Path -LiteralPath $file) { try { (Get-Item -LiteralPath $file).IsReadOnly = $false } catch { } }
    Say ("fetching for view " + $name)
    [void](Call 'GET' '/form-helper/view-file' $null $file $null)
    (Get-Item -LiteralPath $file).IsReadOnly = $true
    Say ("view copy: " + $file + " (" + (Get-Item -LiteralPath $file).Length + " bytes, read-only)")
    if (-not $NoOpen) { Start-Process -FilePath $file; Say 'opened read-only' }
    Say 'done (view only: nothing is sent to SAIL)'
    exit 0
  }

  $info = Call 'GET' '/form-helper/session' $null $null $null
  if ($info -notmatch '"fileName"\s*:\s*"([^"]+)"') { throw 'SAIL did not say which form to open.' }
  $name = $matches[1]
  if ($name -notmatch '^[A-Za-z0-9 ._()\-]+\.(docx|xlsx)$') { throw 'SAIL sent a file name that cannot be used.' }

  $work = Join-Path (Join-Path $root 'work') $script:session.Substring(0, 12)
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
  New-Item -ItemType Directory -Force $work | Out-Null
  $file = Join-Path $work $name
  Say ("fetching " + $name)
  [void](Call 'GET' '/form-helper/file' $null $file $null)
  $sent = Sha ([IO.File]::ReadAllBytes($file))
  Say ("local copy: " + $file + " (" + (Get-Item -LiteralPath $file).Length + " bytes)")
  if (-not $NoOpen) { Start-Process -FilePath $file; Say 'opened in the editor' }

  $sawEditor = $false; $refused = $false; $uploads = 0; $started = Get-Date; $lastBeat = Get-Date; $offline = $false
  while ($true) {
    Start-Sleep -Milliseconds 1500
    # Word and Excel put an owner file "~$..." beside the form while it is open.
    $editorOpen = @(Get-ChildItem -LiteralPath $work -Force -Filter '~$*' -ErrorAction SilentlyContinue).Count -gt 0
    if ($editorOpen) { $sawEditor = $true }
    if (Test-Path -LiteralPath $file) {
      $bytes = ReadShared $file
      if ($bytes -and $bytes.Length -gt 0) {
        $now = Sha $bytes
        if ($now -ne $sent) {
          try {
            [void](Call 'POST' '/form-helper/save' $bytes $null @{ 'X-Form-File-Name' = $name })
            $sent = $now; $uploads++; $refused = $false
            if ($offline) { $offline = $false; Say 'SAIL is reachable again' }
            Say ("saved to SAIL (" + $bytes.Length + " bytes)")
          } catch {
            $code = ReplyCode $_
            if ($code -eq 409 -or $code -eq 403) {
              # SAIL has closed the form (completed, approved, work order submitted, session ended): final.
              $why = ReplyText $_
              if (-not $why) { $why = 'The form can no longer be changed in SAIL.' }
              Say ("REFUSED by SAIL (reply " + $code + "): " + $why)
              if (-not $refused) {
                Tell ($why + "`n`nYour last change was NOT saved to SAIL. Close this document.") 48
                try { (Get-Item -LiteralPath $file).IsReadOnly = $true } catch { }
              }
              $refused = $true; $sent = $now   # do not send the same content again
            } elseif ($code -ge 400 -and $code -lt 500) {
              # SAIL could not accept THIS save (for example the file was saved in another format). The user can save again.
              $why = ReplyText $_
              if (-not $why) { $why = 'SAIL could not accept this save.' }
              Say ("REFUSED by SAIL (reply " + $code + "): " + $why)
              Tell ($why + "`n`nThis save was NOT stored in SAIL. Correct it and save the form again.") 48
              $sent = $now   # do not send the same content again; the next save is sent
            } else {
              if (-not $offline) { $offline = $true; Say ("could not reach SAIL, will keep trying: " + $_.Exception.Message) }
            }
          }
        }
      }
    }
    if (((Get-Date) - $lastBeat).TotalSeconds -ge 30) {
      $lastBeat = Get-Date
      try { [void](Call 'GET' '/form-helper/session' $null $null $null) } catch {
        $code = ReplyCode $_
        if ($code -ge 400 -and $code -lt 500 -and -not $refused) {
          $why = ReplyText $_; if (-not $why) { $why = 'The edit session has ended in SAIL.' }
          Say ("session ended (reply " + $code + "): " + $why)
          Tell ($why + "`n`nFurther changes will NOT be saved to SAIL. Close this document.") 48
          try { (Get-Item -LiteralPath $file).IsReadOnly = $true } catch { }
          $refused = $true
        }
      }
    }
    if ($sawEditor -and -not $editorOpen) { Say 'editor closed'; break }
    $age = ((Get-Date) - $started).TotalSeconds
    if (-not $sawEditor -and -not $NoOpen -and $age -gt 900) { Say 'the editor never opened the form; stopping'; break }
    if ($IdleExitSeconds -gt 0 -and $age -gt $IdleExitSeconds) { Say 'stopping (automated check)'; break }
  }
  Start-Sleep -Milliseconds 800
  # One last look: a save made in the moment of closing.
  if (-not $refused -and (Test-Path -LiteralPath $file)) {
    $bytes = ReadShared $file
    if ($bytes -and $bytes.Length -gt 0 -and (Sha $bytes) -ne $sent) {
      try { [void](Call 'POST' '/form-helper/save' $bytes $null @{ 'X-Form-File-Name' = $name }); $uploads++; Say 'last change saved to SAIL' }
      catch { Say ('the last change could not be saved: ' + $_.Exception.Message); Tell 'The last change could not be saved to SAIL. Open the form again from SAIL and check it.' 48 }
    }
  }
  try { [void](Call 'POST' '/form-helper/finish' $null $null $null) } catch { }
  try { (Get-Item -LiteralPath $file).IsReadOnly = $false } catch { }
  try { Remove-Item -LiteralPath $work -Recurse -Force; Say 'local copy removed' } catch { Say ('could not remove the local copy: ' + $_.Exception.Message) }
  Say ("done. saves sent to SAIL: " + $uploads)
} catch {
  $why = ReplyText $_
  if (-not $why) { $why = $_.Exception.Message }
  Say ("ERROR: " + $why)
  Tell ("The form could not be opened.`n`n" + $why) 16
  exit 1
}
