# POC API workflow and implementation guide

**Status:** planning document. The POC service URLs have not been applied to the runtime configuration, and no database integration is implemented by this document.

## Goal

Move the existing Parcel Fabric API workflow to the `ParcelFabric_POC` ArcGIS Enterprise services while preserving the current API routes, authentication, and LAIS transaction behavior. Treat this as a configuration migration first. Do not change API behavior or add PostgreSQL until the open database decision below is resolved.

## Target ArcGIS services

Configure these values in the new deployment's protected environment configuration. `PORTAL_URL` is the Portal base URL, not its browser home page.

| API setting | POC service |
|---|---|
| `PORTAL_URL` | `https://gis.qtglobal.rw/portal` |
| `ARCGIS_SERVER_URL` | `https://gis.qtglobal.rw/server` |
| `MAP_SERVER_URL` | `https://gis.qtglobal.rw/server/rest/services/ParcelFabric_POC/MapServer` |
| `FEATURE_SERVER_URL` | `https://gis.qtglobal.rw/server/rest/services/ParcelFabric_POC/FeatureServer` |
| `PARCEL_FABRIC_SERVER_URL` | `https://gis.qtglobal.rw/server/rest/services/ParcelFabric_POC/ParcelFabricServer` |
| `VERSION_MANAGEMENT_SERVER_URL` | `https://gis.qtglobal.rw/server/rest/services/ParcelFabric_POC/VersionManagementServer` |
| `VALIDATION_SERVER_URL` | `https://gis.qtglobal.rw/server/rest/services/ParcelFabric_POC/ValidationServer` |

These settings are already supported by [server/src/config/env.ts](../server/src/config/env.ts). Set `APP_ORIGINS` to the browser-visible application origin. Set `LAIS_ARCGIS_REFERER` to the referer configured for the LAIS ArcGIS account.

The POC service's layer and table IDs have not been confirmed. The existing defaults assume the Plot layer is `FeatureServer/17` and the KGL records table is `FeatureServer/2`. Before enabling LAIS workflows, inspect the POC FeatureServer metadata and set `LAIS_PARCEL_LAYER_URL` and `LAIS_KGL_RECORDS_TABLE_URL` to the verified layer/table URLs. Also verify the field names, domains, branch-versioning, and required editing capabilities.

## Existing request and data flow

```text
Browser ── HTTPS ──► Parcel Fabric API (/api/*)
  │                       ├── validates Portal identity and application role
  │                       ├── ArcGIS requests use the signed-in user's token
  │                       ├── LAIS endpoints use the configured server account/API key
  │                       └── audit, bookmarks, transaction ledger and webhook state
  └── ArcGIS Portal sign-in and map/service access

LAIS ── X-API-Key ──► /api/lais/transactions
                            ├── validate request and parcel state
                            ├── create a named branch version
                            ├── keep an idempotency/status record
                            └── GIS editor reviews and edits the version
                                  └── editing-done / approve / reject workflow
```

### Browser and GIS workflow

1. The browser loads the web app and signs in through Portal.
2. The browser calls the API under `/api`. The API validates the Portal token and maps the user's Portal privileges/groups to an application role.
3. ArcGIS operations use that user's identity and the configured Map, Feature, Parcel Fabric, Version Management, and Validation services. The API does not substitute a shared database for ArcGIS parcel editing or branch-version management.
4. The user edits a named version, saves or discards edits, validates as needed, and reconciles/posts according to the existing UI workflow.
5. The API records audit events and stores user bookmarks. These and the LAIS ledger/outbox currently use files under `server/data/` by default, not PostgreSQL.

### LAIS workflow

1. LAIS submits a transaction to `POST /api/lais/transactions` with `X-API-Key`.
2. The API validates the request, checks the referenced parcels against the FeatureServer, applies the transaction-type rules, prevents duplicate/overlapping open transactions, and creates a named public branch version.
3. A GIS editor opens the transaction version. The editor's start-editing workflow can add the KGL record row in that same version.
4. The editor completes and saves the GIS work. If the editing-done flow is enabled, the API notifies LAIS; LAIS can then approve or reject. Approval posts the reviewed version, while rejection leaves the version for revision.
5. LAIS reads transaction status through the existing transaction GET endpoints. Webhook delivery state is retried and persisted by the API.

The full existing request shapes, validation rules, state transitions, and error cases are documented in [LAIS-INTEGRATION.md](./LAIS-INTEGRATION.md). The API route list is generated as OpenAPI at `/api/openapi.json`; Swagger UI is at `/api/docs` when enabled.

## API areas to preserve

All routes have the `/api` prefix.

| Area | Routes / purpose |
|---|---|
| System | `GET /health`, `GET /config` |
| Authentication | `GET /auth/session`, `POST /auth/signed-in`, `POST /auth/signed-out` |
| Audit | `POST /audit`, `GET /audit`, `POST /client-log` |
| Bookmarks | `GET /bookmarks`, `PUT /bookmarks` |
| LAIS transactions | `POST /lais/transactions`, `GET /lais/transactions`, `GET /lais/transactions/:transactionId`, transaction changes, approve and reject |
| LAIS editing | list transactions, inspect changes/preview, submit editing-done |
| LAIS records | `POST /lais-records/start-editing` |
| LAIS workflow | list pending work and start a version for a GIS object |
| Subdivision webhooks | list events/waiting work and replay an event |

Keep the existing authentication policy, response shapes, status codes, idempotency behavior, audit events, and version-editing safety rules. Do not treat successful HTTP startup as proof the POC services support these workflows.

## PostgreSQL: decision required before implementation

The current API has no PostgreSQL client or database schema. Its file-backed audit log, bookmarks, LAIS ledger, and webhook outbox are distinct from GIS parcel/version data, which remains in ArcGIS.

Before adding a database connection, decide which API-owned data PostgreSQL should store:

- **No PostgreSQL integration:** keep the existing file-backed stores and only configure the POC ArcGIS services.
- **Move API-owned state to PostgreSQL:** define schemas, migrations, transaction/idempotency and retry semantics, backup/restore, and a one-time migration from the current files. Keep parcel editing and branch-version workflows in ArcGIS.
- **Use PostgreSQL as a parcel-data source:** this would change the GIS architecture and is not equivalent to the current ArcGIS workflow. Do not implement it as a drop-in replacement for the FeatureServer.

Do not connect the application as the PostgreSQL superuser. Create a dedicated least-privilege application role after the database's intended responsibility is agreed. Store its secret in the deployment's secret manager or protected environment configuration; never put credentials in this document, source control, or client-side code.

## Implementation and verification checklist

1. Inspect the POC service metadata with the existing service-inspection tooling and authenticated access where required.
2. Confirm service reachability, Portal sign-in, service permissions, layer/table IDs, branch versioning, fields/domains, and the LAIS service account's required capabilities.
3. Configure the POC ArcGIS URLs in the new host's `server/.env` or secret manager. Keep secrets and host-specific configuration out of tracked files.
4. Decide whether PostgreSQL is unused or will store API-owned state. If used, design and test migrations before switching any writes.
5. Build and run the existing server tests. Verify `GET /api/health`, Portal login, map/service access, version editing, validation, audit/bookmarks, and every enabled LAIS/webhook flow.
6. Exercise LAIS against a disposable POC version and test duplicate submission, retry/restart behavior, approve/reject, and failure handling. Confirm no unintended edit or post reaches the default version.
7. Back up the current `server/data/` state before migration. Run a single API instance unless shared locking and storage have been implemented.
8. Switch traffic only after smoke tests pass. Keep the previous host/configuration available for rollback.
