# ADR-0020: Автоматические бэкапы, проверка архива и offsite-хук

- **Статус:** принято
- **Дата:** 20.12.2026 (v1.2, V12-08)
- **Связанные:** `docs/OPERATIONS.md §3`, `docs/CONFIGURATION.md`, `deviations.md` D-22

## Контекст
Скрипты backup/restore были, но `install.sh` ставил только updater-timer; UI backup не передавал ключ, пути ключа расходились, не было проверки архива и offsite.

## Решение
- Единый ключ `/var/lib/howmuchisthefish/backup.key` (root, `600`) создаётся идемпотентно `install.sh`; используется таймером, root-helper (`updater.sh --password-file`), `apply_update.sh`, `restore.sh`, `verify-backup.sh`.
- systemd unit/таймер `howmuchisthefish-backup` (ежедневно 03:15, `Persistent=true`, `--keep 14`); `backup.sh` поддерживает `--password-file`, `--keep`, `BACKUP_PASSWORD_FILE`, `BACKUP_OFFSITE_CMD` (путь архива в `$BACKUP_FILE`/`$1`; ошибка хука не удаляет локальный архив).
- `verify-backup.sh`: расшифровка openssl во временный каталог с trap, `tar -tzf`, проверка `manifest.json` (`label`/`createdAt`/`version`), `storage.tar.gz`, `database.dump` через `pg_restore --list`.
- Runbook restore-drill на отдельном стенде — `OPERATIONS.md §3`.

## Последствия
RPO локального автобэкапа — до 24 ч; offsite включает владелец командой. KMS/ротация ключей остаются v1.3 (D-22); ключ нужно хранить отдельно от архивов.
