---
name: Development watcher and migration safety
description: Source edits can indirectly run startup database migrations through the existing development watcher.
---

For work that prohibits database operations or restarts, do not assume avoiding explicit migration commands is sufficient. An already-running development watcher can restart on source edits, and startup automatically discovers and applies SQL migrations.

**Why:** During a no-manual-migration task, an automatic source reload applied the newly prepared SQL to the development database before this interaction was noticed.

**How to apply:** Before editing server code or placing SQL in the active migration directory, inspect the running command and startup behavior. Obtain permission to pause the watcher, or agree on a staging location outside automatic discovery. Do not change workflow settings or remove database objects without authorization. If an automatic migration occurs, disclose the log evidence promptly; do not silently claim that the database was untouched or attempt unapproved cleanup.
