# Technical menu access API

`GET /technical/api/access-control/my-menus` returns the active Technical menu
tree and effective permissions for the caller's role. The caller role is read
from the verified JWT first, then from the forwarded RBAC identity.

Callers may select a role by its UUID:

```sh
curl "https://<your-host>/technical/api/access-control/my-menus?roleRuid=7a55c5d8-7c83-47eb-b71d-88bb2542ca32"
```

Replace the host and UUID with values for your environment. The UUID
must identify an active, non-deleted role. The `roleRuid` override does not
require an authenticated or administrator identity, so anyone who can reach
the endpoint and knows a role UUID can inspect that role's permissions.
