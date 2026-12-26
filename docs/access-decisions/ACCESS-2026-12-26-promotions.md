# ACCESS-2026-12-26-promotions

- Decided: 2026-12-26, by the CRM owner in the booking and promotion review

## Decision

Use a promotions directory, apply the single best discount and separate the duties of leaders, accounting and sales.

- Senior managers and leadership manage codes and the business discount cap.
- Accounting and those leaders can read the directory, report and change history.
  Both the /promos page and revenue access are required for this financial data.
- Managers, leaders and operational cashier roles can quote a code and apply it
  to an authorized sale. Accounting has reporting access only by default.
  The action grants no additional booking, cash-register or receipt permissions.

The directory has its own page permission, independent of the operations center.
The API checks business access and rechecks pricing at order creation.
No public endpoint can record a usage outside those transactions. Historical
usage still counts toward personal and overall limits.
