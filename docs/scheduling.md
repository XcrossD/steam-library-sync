# Scheduling Periodic Syncs

You can automate `steam-library-sync` in three ways depending on your setup.

---

## Option 1: Built-in Cron Scheduler (Docker — Easiest for Linux Servers)

Keep the container running with `docker compose up -d`, then either:
- Enable **Built-in Cron Scheduler** in the **Settings** tab of the Web Dashboard (e.g. `0 3 * * *` for daily at 3:00 AM), **or**
- Set `CRON_SCHEDULE=0 3 * * *` in `docker-compose.yml`.

Pair this with a **Discord** or **ntfy** webhook URL in Settings so you get alerted if a new game syncs, a Steam Wishlist overlap is found, or a refresh token ever expires.

---

## Option 2: Linux Host `crontab` (One-Shot Runs)

If you don't want the Web Dashboard running 24/7, schedule a one-shot CLI sync via `crontab -e`:

### With Docker
```cron
0 3 * * * cd /path/to/steam-library-sync && docker compose run --rm --no-deps --entrypoint node steam-library-sync dist/cli/index.js sync >> /var/log/steam-library-sync.log 2>&1
```

### With native Node.js
```cron
0 3 * * * cd /path/to/steam-library-sync && /usr/bin/node dist/cli/index.js sync >> /var/log/steam-library-sync.log 2>&1
```

### Optional: `systemd` Timer
Create `/etc/systemd/system/steam-library-sync.service`:
```ini
[Unit]
Description=Sync GOG and Epic libraries to Steam
After=network-online.target

[Service]
Type=oneshot
WorkingDirectory=/path/to/steam-library-sync
ExecStart=/usr/bin/node dist/cli/index.js sync
Environment=DATA_DIR=/path/to/steam-library-sync/data
```

Create `/etc/systemd/system/steam-library-sync.timer`:
```ini
[Unit]
Description=Run steam-library-sync daily

[Timer]
OnCalendar=*-*-* 03:00:00
Persistent=true

[Install]
WantedBy=timers.target
```

Enable it:
```bash
sudo systemctl enable --now steam-library-sync.timer
```

---

## Option 3: Windows Task Scheduler

Open PowerShell and adjust the path to your clone:

```powershell
$projectDir = "C:\path\to\steam-library-sync"
$nodePath = (Get-Command node).Source

$action = New-ScheduledTaskAction `
  -Execute $nodePath `
  -Argument "dist\cli\index.js sync" `
  -WorkingDirectory $projectDir

$trigger = New-ScheduledTaskTrigger -Daily -At 3:00AM
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable

Register-ScheduledTask `
  -TaskName "SteamLibrarySync" `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description "Sync owned GOG and Epic Games libraries to Steam"
```

Because `-StartWhenAvailable` is set, if your PC was turned off at 3:00 AM, Windows will run the sync shortly after you power it back on.
