#!/bin/sh
# Saves the database and the stored files into a folder (default: ./backups) and removes backups older than 30 days.
# Copy that folder to another place afterwards: a backup on the same server does not survive the server.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
to=${1:-$here/backups}
mkdir -p "$to"
to=$(cd "$to" && pwd)
cd "$here"
umask 077
name=$(date -u +%Y-%m-%dT%H%M%SZ)
docker compose exec -T postgres pg_dump -U postgres --format=custom fip >"$to/$name.dump.part"
docker compose exec -T api tar -C /data/files -czf - . >"$to/$name.files.tgz.part"
# Only a complete backup gets its final name.
mv "$to/$name.dump.part" "$to/$name.dump"
mv "$to/$name.files.tgz.part" "$to/$name.files.tgz"
find "$to" -maxdepth 1 -type f \( -name '20*.dump' -o -name '20*.files.tgz' -o -name '20*.part' \) -mtime +30 -delete
echo "Saved $to/$name.dump and $to/$name.files.tgz"
