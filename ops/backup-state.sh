#!/usr/bin/env bash
set -euo pipefail
# Stop the sole writer so SQLite + append-only evidence share one recovery point.
install -d -m 700 /var/backups/troia
backup="/var/backups/troia/state-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
trap 'systemctl start troia.service' EXIT
systemctl stop troia.service
tar -czf "$backup" -C /var/lib/troia state
chmod 600 "$backup"
# Retain local daily recovery points for two weeks. Off-host copies remain an operator responsibility.
find /var/backups/troia -maxdepth 1 -name 'state-*.tar.gz' -mtime +14 -delete
