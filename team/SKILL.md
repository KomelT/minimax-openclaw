---
name: minimax
description: "Plan or perform scoped Slovenian Minimax accounting API reads and separately approved mutations."
---

# Minimax SI

1. Identify the operation, organization and records. Verify the authenticated requester's authority for this exact organization, data and action through a requester-bound connector or an approved operator route. A token, configured app or accessible org list is not proof. Without verified scope, analyze authorized user-provided records or prepare an offline endpoint and payload preview. Do not use shared host secrets, default credentials or another session.
2. Verify method, route, fields, pagination and RowVersion against the [developer guide](https://help.minimax.si/help/api-navodila-za-razvijalce) and [SI API reference](https://moj.minimax.si/SI/API). Return the minimum authorized fields. Never expose credentials. Stop on the first authentication error to avoid locking the external application.
3. For mutations, preview exact method, organization and record, payload and side effects; obtain explicit approval and mandatory tool approvals. Read current state where practical and refresh RowVersion before updating. Request new approval if the scope changes.
4. Verify via allowed response metadata or a scoped follow-up read. Validate any Location against the documented origin and organization. Report status, relevant IDs and uncertainty; do not automatically retry authentication, validation, concurrency or uncertain writes.
