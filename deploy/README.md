# Deploy assets

Example operations files for a single-host Remi deployment: nginx in front,
the Node server under systemd, Postgres 17 in Docker. Copy them onto the
server by hand and adapt names, paths and domains. Nothing here is applied
automatically, and no file in this directory contains a real secret.

| File                      | Purpose                                   |
| ------------------------- | ----------------------------------------- |
| `remi.service.example`    | Hardened systemd unit for the game server |
| `nginx-remi.conf.example` | TLS-terminating reverse proxy with limits |
| `backup-postgres.sh`      | `pg_dump` wrapper with retention          |
| `remi-backup.service`     | Oneshot unit that runs the backup script  |
| `remi-backup.timer`       | Daily schedule for the backup             |
| `README.md`               | This file                                 |

## Install the server unit

```bash
# On the server, as root
cp deploy/remi.service.example /etc/systemd/system/remi.service
# Edit User/WorkingDirectory/ExecStart if the install paths differ.
systemctl daemon-reload
systemctl restart remi
systemd-analyze security remi
journalctl -u remi -f
```

The unit applies `ProtectSystem=strict` and `ProtectHome=tmpfs`, with
`BindPaths=/home/remi/remi` and `ReadWritePaths=/home/remi/remi/server/logs`.
The writable log path must match `LOG_FILE_PATH` in `server/.env.example`.
If the server fails to start, relax the directive that broke it rather than
removing the whole block.

## Install the nginx config

The two `limit_req_zone` / `limit_conn_zone` directives at the top of
`nginx-remi.conf.example` belong in the `http` context — put them in
`/etc/nginx/nginx.conf` or a file under `/etc/nginx/conf.d/`. The server
blocks go in `/etc/nginx/conf.d/remi.conf`. Replace `example.com` and the
Let's Encrypt paths.

```bash
nginx -t && systemctl reload nginx
```

`X-Forwarded-For` is overwritten, not appended, because the app runs with
`TRUST_PROXY_HOPS=1`. Keep that pairing: if you add another proxy layer,
raise `TRUST_PROXY_HOPS` and revisit the header.

## Install the database backup

```bash
# On the server, as root
install -m 755 deploy/backup-postgres.sh /usr/local/bin/remi-backup-postgres.sh
install -m 644 deploy/remi-backup.service /etc/systemd/system/remi-backup.service
install -m 644 deploy/remi-backup.timer /etc/systemd/system/remi-backup.timer

cat >/etc/remi-backup.env <<'EOF'
BACKUP_DIR=/var/backups/remi
RETENTION_DAYS=14
PG_CONTAINER=remi-postgres-prod
PG_USER=remi
PG_DB=remi
EOF
chmod 600 /etc/remi-backup.env

systemctl daemon-reload
systemctl enable --now remi-backup.timer
systemctl start remi-backup.service   # run once now
systemctl list-timers remi-backup.timer
```

`PG_CONTAINER` must be the container name on the server, and `PG_DB` must
match `POSTGRES_DB` in the production compose file (the dev
`docker-compose.yaml` uses `remi_dev`).

Dumps are written mode 600 under `BACKUP_DIR`. Test a dump without touching
production:

```bash
latest="$(ls -1t /var/backups/remi/remi-*.dump | head -1)"
pg_restore --list "$latest" >/dev/null && echo "dump is readable"
# Restore into a scratch database, never into prod:
docker exec -i remi-postgres-prod createdb -U remi restore_check
docker exec -i remi-postgres-prod pg_restore -U remi -d restore_check <"$latest"
docker exec -i remi-postgres-prod dropdb -U remi restore_check
```

A local dump does not survive disk or host loss. Add an off-box copy
(rclone, rsync, or a second timer) — the script leaves a TODO for it.

## Manual server hardening checklist

These are one-time operator actions, not automated by anything in this
repo. Each line says why it matters and the command to check or fix it.

1. **Protect the environment file.** `server/.env` holds `JWT_SECRET`, the
   Google OAuth secret and the database password. Run
   `chmod 600 /home/remi/remi/server/.env`. If the file was ever readable
   by another user or group, rotate `JWT_SECRET`, `OAUTH_GOOGLE_CLIENT_SECRET`
   and the Postgres password, then restart the service.
2. **Bind the app to loopback.** With nginx on the same machine, set
   `HOST=127.0.0.1` in `server/.env` so the firewall is not the only thing
   hiding port 3000. Check the listener with `ss -ltnp | grep 3000`.
3. **Patch the OS.** Run `dnf upgrade --security` and reboot when the kernel
   or glibc changes: `dnf needs-restarting -r`.
4. **Slow down SSH attacks.** Install fail2ban with the `sshd` jail, then set
   `PermitRootLogin no` and `X11Forwarding no` in `/etc/ssh/sshd_config` and
   reload sshd.
5. **Turn SELinux enforcing.** After checking for denials with
   `ausearch -m avc -ts recent`, set `SELINUX=enforcing` in
   `/etc/selinux/config` and reboot. Verify with `getenforce`.
6. **Scrub shell history.** Remove any line containing a secret from
   `~/.bash_history` (and root's), e.g. grep for `JWT_SECRET`, `PASSWORD`,
   `DATABASE_URL` first, then rewrite the file.
7. **Use read-only deploy keys.** A full private key on the server can push
   to the repo. Replace it with a read-only deploy key
   (`ssh-keygen -t ed25519 -f ~/.ssh/remi_deploy`) and restrict it in the
   repository settings.
8. **Keep the healthcheck database in sync.** In the production compose
   file, the Postgres healthcheck's `-d` argument must match `POSTGRES_DB`;
   otherwise `pg_isready` checks the wrong database. Confirm with
   `docker inspect --format '{{json .Config.Healthcheck}}' <container>`.
