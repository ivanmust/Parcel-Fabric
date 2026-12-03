# LAIS ↔ GIS transaction integration

## Design (implemented)

LAIS transaction submissions are recorded **on the existing Plot layer** (`ParcelFabric/FeatureServer/17`) and **only inside a named branch version** — never in `sde.DEFAULT`. When a GIS editor starts editing that transaction, a matching row is also added to `kgl_records` in the same version.

```
LAIS ──POST /api/lais/transactions (X-API-Key)──► GIS Integration API
                                                   1. validate the request (UPI or UPIs; parcel count per type)
                                                   2. each UPI = exactly one CURRENT Plot in sde.DEFAULT
                                                      (retired UPI → UPI_EXPIRED + the current UPIs that replaced it)
                                                   2b. Merge: the parcels are neighbours, one connected group
                                                      (ArcGIS relation F***1****: boundaries share a line)
                                                   3. Transaction_ID not already recorded (DEFAULT or its version)
                                                   4. create PUBLIC version  {TYPE}-{CASE_NUMBER}-{DATE}
                                                      e.g. SUBV-CASE123-20261125
                                                   5. startReading → startEditing → applyEdits(gdbVersion, sessionID)
                                                      → stopEditing(saveEdits=true) → stopReading
GIS editors ── Version Manager ▸ LAIS transactions ── open version ▸ review ▸ reconcile/post
```

Code: [server/src/modules/lais/](../server/src/modules/lais/) (domain: submit, status, completion; repositories: Plot layer, versions, ledger), [arcgis-client.ts](../server/src/common/arcgis/arcgis-client.ts) (token + Referer), [lais-transactions.controller.ts](../server/src/modules/lais/controllers/lais-transactions.controller.ts) (HTTP), tests in [server/test/lais.test.ts](../server/test/lais.test.ts) (`npm test` in `server/`, fake ArcGIS, no network).

## Parcels per transaction

`UPI` (one parcel) or `UPIs` (a list, max 20), not both.

| Type | Parcels | Extra check |
| --- | --- | --- |
| Subdivision | exactly 1 | — |
| Merge | 2 or more | neighbours: one connected group sharing boundary lines (corner contact doesn't count); same rule as the web editor's Merge |
| CorrectBoundaries | 1 or more | — |
| CreatePlot | 0 or more | — |

In `attributes` mode the transaction fields are written on every listed parcel. Resending the same parcels in a different order is the same transaction.

## API key change without downtime

Put the old key in `LAIS_API_KEY_PREVIOUS` and the new one in `LAIS_API_KEY`, restart; both work (the log warns while the old one is used). When LAIS has switched, empty `LAIS_API_KEY_PREVIOUS` and restart.

## Write modes (`LAIS_WRITE_MODE`)

- **`version-only` (current default):** the LAIS ArcGIS account only **reads** GIS and **creates** the public version (steps 1–4). It makes no edit calls, so it needs no editing licence. The accepted transaction is kept in the server ledger `server/data/lais/transactions.json` (idempotency, duplicate detection, status). The version description says `LAIS <type> UPI <upi> <Transaction_ID>`; the fields below are left for GIS editors.
- **`attributes`:** additionally performs step 5 and writes the fields below on the Plot inside the version. Requires the Portal **Advanced Editing** user type extension on the LAIS account (without it ArcGIS refuses `startEditing`; the API then answers 503).

## How LAIS learns that GIS finished (both write modes)

LAIS asks; the API never calls LAIS. `GET /api/lais/transactions/{Transaction_ID}` for one transaction, or `GET /api/lais/transactions?updatedSince=…` for the dashboard (pass the previous response's `next_updated_since`; only transactions whose stage, result or warnings changed come back).

`stage`:
- `InReview`: the change is not in sde.DEFAULT yet.
- `Posted`: an editor did the work in the version and Reconcile & Post put it in sde.DEFAULT. `result` gives the resulting `parcels` (UPI, area, location, `current`), the `retired_parcels` (expired UPIs, each with its `end_date`: the `end_date` stored in GIS if the Parcel layer has that field, else the registrar's approval time, else the time the change was posted) and the Parcel Fabric `records`. On approval GIS also writes `end_date` on the replaced parcel, but only when the Parcel layer has an `end_date` date field (the live layer 15 did not on 2026-12-01; the API logs a warning at approval). The parcels are fixed when the API first sees the change. Their attributes are re-read on every call, so a UPI that GIS assigns later shows up and the `UPI_MISSING` warning goes.
- `Closed`: the version is gone and the change never reached sde.DEFAULT (cancelled). A resubmission does not recreate it.

How the API finds the change, reading sde.DEFAULT only, with no licence needed:
1. **The record named after the version.** Editors name the Parcel Fabric record like the version, e.g. record `SUBV-000008-20261120`; a record with the Transaction_ID in `transaction_id` also counts. A record reaches DEFAULT only when its version is posted. Its parcels are the ones it created; the ones it retired are history. This is the only signal for a CreatePlot without a parent.
2. **Lineage.** The transaction's parcels (ObjectIDs kept at submission) are retired in DEFAULT. The result is the current parcels that the retiring record created over them.
3. **CorrectBoundaries** edits parcels in place: its posted record, or in `attributes` mode its posted fields, means the corrected parcels are the result.

**Editors:** name the record after the version, and run **Assign UPIs** before posting. Otherwise LAIS sees `UPI_MISSING`. A CorrectBoundaries without a record named after the version, posted in `version-only` mode, is never detected as Posted.

`area_sqm` comes from `size`, or the shape area when `size` is empty. The location fields are empty on parcels the editor creates unless the editor fills them.

<<<<<<< HEAD
## "Edits done": GIS tells LAIS the work is ready for approval (built; switched off)
=======
## Parcel preview: the parent before the change, the resulting parcels after it, with their UPIs (built)

`GET /api/lais/transactions/{Transaction_ID}/parcel-preview[?format=json|svg]`, `X-API-Key` like the rest of the LAIS API. Read-only (it never edits or locks anything), so LAIS can call it whenever the registrar opens a transaction.

- **Left (before):** the transaction's parcel(s) as they are in sde.DEFAULT, with UPI and area. **Right (after):** the parcels the GIS editor saved in the transaction's version (or, once posted, the official parcels), each with its UPI and area. Both sides use the same scale, and a dashed line on the right marks the original boundary.
- `format=json` (default): the usual LAIS envelope; `data` has `state`, `stage`, `parent_parcels[]` and `child_parcels[]` (`UPI`, `upi_status`, `parcel_ref`, `area_sqm`, location, GeoJSON `geometry` in EPSG:4326), `totals`, `bbox`, `warnings[]` and `svg` (the picture as an SVG document, to show inline). Use the GeoJSON to draw your own map. `format=svg` returns the picture alone as `image/svg+xml`, usable as `<img src>` (the key is a header, so fetch it from your server and pass the image on).
- **`state`:** `awaiting_edit` (the editor has not saved the subdivision yet: only the parent is drawn) · `proposed` (the editor's saved work; not official yet) · `posted` (official, in sde.DEFAULT) · `closed` (the version was removed without posting).
- **`upi_status` of a resulting parcel:** `assigned` (GIS holds the UPI) · `planned` (reserved by the approval that is posting it) · `pending` (GIS assigns the UPI when the registrar approves; the picture says "UPI at approval"). So a parcel proposed by the editor has no UPI yet; after approve the same call shows the real ones.
- **Errors:** `404 NOT_FOUND` (unknown Transaction_ID), `400 INVALID_FORMAT`, `409 VERSION_IN_USE` (the editor is saving: retry in a moment), `502` (GIS unavailable). `warnings[]` flags things like areas that do not add up, a subdivision with a single resulting parcel, or a CorrectBoundaries already posted (the original boundary is then no longer kept).

## A LAIS version this server did not record

The editors' send icon (LAIS transactions ▸ paper plane) only appears for transactions in this server's ledger (`server/data/lais/transactions.json`), which only `POST /api/lais/transactions` fills. If LAIS submitted to another copy of the API (or the ledger was lost), the version exists in GIS but this server has no record: the row shows "Not recorded on this server" and a **link icon** ("Register this version on this server"). It calls `POST /api/lais-editing/transactions/adopt` `{ "version_name", "UPIs"? }` (editors only; `LAIS_EDITING_DONE` on), which rebuilds the record from the version's own name (`{TYPE}-{CASE_NUMBER}-{DATE}`) and description (`LAIS {Type} UPI {first UPI}[ +n] {Transaction_ID}`), re-checks that the UPIs are current parcels, and changes nothing in GIS. After that the send icon works.

- Only the **day** of the transaction is known (from the name); the time, offset and `Transaction_Status` LAIS sent are not kept by GIS. If LAIS later sends the same transaction here with the same type, UPIs and day, it is recognised (`409 ALREADY_RECORDED`).
- A Merge or CorrectBoundaries over several parcels: the description names only the first UPI, so the request must carry all of them (`422 upis_required`).
- Refused with `422 parcel_not_available` when a parcel is no longer current (already posted), `409 upi_in_transaction` when another open transaction holds it, `422 transaction_id_unreadable` when the description was cut short. Audit: `lais.transaction.adopt`.
- This is a workaround. The real fix is for GIS and LAIS to use one API server, so that every submission is recorded where the editors work.

## "Editing done": GIS tells LAIS the work is ready for approval (built; switched off)
>>>>>>> 737836b146f8b489697b5618c8cc366c5760b72e

The approval flow agreed with LAIS on 2026-11-26:
1. LAIS submits the transaction; GIS creates its version (above).
2. The GIS editor does the work in the version, saves it, and presses **Edits done** (Version Manager ▸ LAIS transactions). GIS generates an `event_id` and sends the proposed parcels to an endpoint LAIS hosts. **Built.** The preview is before sending, so its `event_id` remains null; the generated ID is shown in the confirmation after submission.
3. The registrar decides in LAIS, which calls GIS (**built**, tested against the fake GIS; live posting needs the licence):
<<<<<<< HEAD
   - `POST /api/lais/transactions/{id}/approve` (no request body): the transaction ID is in the path; GIS uses its latest delivered notification and records the approver as `LAIS`. GIS gives each new parcel its UPI inside the version (the next numbers of the parents' cell after the highest taken: by any parcel, current or historic, in sde.DEFAULT now or in the version — a version sees DEFAULT only as of its last reconcile — or reserved by another approval that has not finished; every page of the cell is read and checked against its count; approvals in one cell run one at a time), fills empty location fields from the parents, then reconciles and posts the version (conflicts abort; nothing is posted).
   - `POST /api/lais/transactions/{id}/reject` `{ "rejected_by", "reason", "event_id"? }`: `event_id` may be omitted to decide on the latest delivered notification. The rejection is recorded and shown to the editor, who revises the work in the same version and presses Edits done again (a new `event_id`). Nothing in GIS changes.
=======
   - `POST /api/lais/transactions/{id}/approve` `{ "approved_by", "event_id"?, "cell"? }` (no `event_id` = the latest work; `cell` only when the parents' UPIs give no single cell, otherwise the new UPIs follow the parent UPI): GIS gives each new parcel its UPI inside the version (the next numbers of the parents' cell after the highest taken: by any parcel, current or historic, in sde.DEFAULT now or in the version — a version sees DEFAULT only as of its last reconcile — or reserved by another approval that has not finished; every page of the cell is read and checked against its count; approvals in one cell run one at a time), fills empty location fields from the parents, then reconciles and posts the version (conflicts abort; nothing is posted).
   - `POST /api/lais/transactions/{id}/reject` `{ "event_id", "rejected_by", "reason" }`: recorded and shown to the editor, who revises the work in the same version and presses Editing done again (a new `event_id`). Nothing in GIS changes.
>>>>>>> 737836b146f8b489697b5618c8cc366c5760b72e
4. The approve response is the transaction (stage `Posted`, result parcels) plus `approval.upis`: the UPI of each new parcel by `parcel_ref`.

**Rules:** Approval uses the latest delivered notification. If the editor changed the work after sending it, approve refuses (`CHANGED_SINCE_SUBMISSION`) and the editor sends the revision. A failed approval (`RECONCILE_CONFLICT`, `VERSION_IN_USE`, GIS down) can be repeated and reuses the same UPIs; a repeat after success is `409 ALREADY_APPROVED` with the UPIs in `data`. GIS infers the cell from the parent parcels or proposed parcels. If it cannot (`CELL_REQUIRED`, such as a Merge across cells), the data must be corrected so GIS can infer the cell; approve has no request body. Audit: `lais.transaction.approve`, `lais.transaction.reject`, `lais.transaction.post`.

**Licence:** the LAIS ArcGIS account needs the **Advanced Editing** user type extension; without it approve answers `503 GIS_NOT_CONFIGURED` and nothing is posted. Checked 2026-11-26 (evening): `qt_testing` now has it (GIS Professional Advanced, Publisher role); an edit in a version and a reconcile without post were accepted live, and a dry run on PS-E2E-LAIS-ED-192733 matched the work sent and would assign 1/02/13/02/3875–3876. The first real post is a change to DEFAULT: do it with QT on an agreed parcel.

**Switch:** `LAIS_EDITING_DONE=false` by default. Keep it off until steps 2 and 3 both work end to end. With it on, Reconcile & post is not offered for LAIS versions (they are posted at approval), and the editors' Assign UPIs step moves to approval.

**Settings:** `LAIS_WEBHOOK_URL` (LAIS's endpoint, e.g. `http://192.168.160.188:8000/transaction/processed`), `LAIS_WEBHOOK_KEY` (the key LAIS issued to GIS, sent as `X-API-Key`), `LAIS_WEBHOOK_METHOD` (`PUT` as LAIS asked, default; or `POST`), `LAIS_WEBHOOK_TIMEOUT_MS` (default 10 s). For local testing, `npm run mock-lais` in `server/` starts a stand-in LAIS endpoint on port 4010 (`MOCK_LAIS_MODE=ok|fail-once|refuse|slow`); it writes what it receives to `server/data/mock-lais/received.jsonl`.

**What GIS sends** (`POST`, JSON, headers `X-API-Key`, `X-GIS-Event-Id`, `X-GIS-Event-Type: editing.completed`), exactly the sample sent to LAIS:
`event_id`, `event_type`, `sent_at`, `Transaction_ID`, `Transaction_Type`, `version_name`, `record_name`, `edited_by`, `parent_parcels[]` (`UPI`, `area_sqm`, `province` … `village`), `proposed_parcels[]` (`parcel_ref` = the Plot's global id, `UPI` null for new parcels, `area_sqm`, location, `geometry` as GeoJSON in EPSG:4326), `totals`.

**Where the data comes from:** the transaction's version, read with the LAIS service account (nothing is edited). The record is the one named after the version (or the editor's active record). Proposed parcels = created by the record and current; parents = retired by the record. For a CorrectBoundaries, the transaction's parcels in the version (proposed) and in DEFAULT (parents). Area = `size`, else the shape area. The editor gets clear refusals when the work does not match the transaction: no record, no parcels, a subdivision into fewer than 2 parcels, a merge into more than 1, or the wrong parcel replaced.

**Delivery:** any 2xx = delivered. 408, 429, 5xx, timeout or no connection = retried with the same `event_id` after about 1, 5 and 15 minutes, then hourly, for 24 hours (status `retrying`, then `failed`). Other 4xx = `refused`, with LAIS's message shown to the editor. Refused or failed notifications can be sent again (a new `event_id`); a delivered one is never resent. The state is kept in the ledger entry (`editingDone`), so retries survive a restart; it does not change the `updated_at` LAIS sees. Every attempt is in the audit log (`lais.editing-done`, `lais.editing-done.delivery`).

**Location on new parcels:** Divide and Merge do not copy province … village to the new parcels, and Assign UPIs (which used to fill them) moves to approval. The web app now copies the parents' location onto the new parcels right after a Divide or Merge, for each field on which all parents agree.

Code: [editing-done.ts](../server/src/modules/lais/domain/editing-done.ts), [lais-editing.controller.ts](../server/src/modules/lais/controllers/lais-editing.controller.ts) (`/api/lais-editing`, signed-in editors or the API key), [src/components/dialogs/EditingDoneDialog.tsx](../src/components/dialogs/EditingDoneDialog.tsx).

## Editing a transaction's version in the web app

**Switch to this version** (Version Manager, or LAIS transactions ▸ Open version) does the whole start in one go: switches to the version, closes the version windows, goes to the map, zooms to the transaction's UPI(s) and selects them, starts editing (which creates the Parcel Fabric record named after the version), makes that record the active one (the Editing panel lists it, locked) and leaves the editor ready. A version that is not a LAIS transaction's only switches and closes the window.

**What the editor may do there** is limited to the transaction, in the editor and again before every edit is sent to ArcGIS (so the Editor's forms, the attribute table and the Parcel Fabric dialogs are all held to it). The type and UPIs come from `POST /api/lais-records/start-editing` (`transaction_type`, `upis`), read when the version is switched to.

| Transaction type | The only edit allowed | On |
|---|---|---|
| Subdivision | Divide (by area, width or a drawn line) | the transaction's UPI; the parts it creates can be divided again |
| Merge | Merge | the transaction's UPIs |
| CorrectBoundaries | Change (shape, attributes) | the transaction's UPIs and their lines and points |
| CreatePlot | Create new parcels (and delete or change what the transaction created) | new parcels |

Whatever the type, the parcels the transaction's own record created (the parts, the merged parcel, a new plot) may be given their UPI and attributes. Everything else is refused with a message naming the parcel or the operation, and nothing is sent to the server: another UPI, a Merge in a Subdivision, retiring or deleting parcels (except a CreatePlot's own), editing the Records table other than the transaction's own record, changing the active record. Each refusal is audited as `lais.edit-refused`. If the version looks like a LAIS transaction's but the transaction cannot be read (API down, or an API that does not send `transaction_type`), editing it stays switched off rather than unlimited. Versions that are not a LAIS transaction's are not limited.

Code: [transactionRules.ts](../src/gis/version-management/transactionRules.ts) (the rules, unit-tested), [transactionScope.ts](../src/gis/version-management/transactionScope.ts) and [transactionGuard.ts](../src/gis/version-management/transactionGuard.ts) (enforcement), [openVersion.ts](../src/gis/version-management/openVersion.ts) (the switch workflow).

## Plot layer fields written (inside the version, `attributes` mode only)

| Field | Value |
| --- | --- |
| `transaction_id` | LAIS `Transaction_ID` (the API takes any length; this field holds 50, so attributes mode refuses longer IDs with `TOO_LONG_FOR_GIS`) |
| `transaction_type` | `Transaction_Type` — domain KGL_TransactionType |
| `transaction_status` | `Transaction_Status` **only if LAIS sends it** — domain KGL_TransactionStatus |
| `transaction_date` | `Transaction_Date` (stored as UTC) |
| `case_` | `Yes` (decided by the API; failed submissions write nothing) |
| `validation_message` | `Validated by the LAIS integration API` |
| `version_status` | `VersionCreated` |
| `version_name` | fully qualified version name, e.g. `svc_lais.SUBV-LAIS-SUB-2026-00125-20261124` |

Version name = `{TYPE}-{CASE_NUMBER}-{DATE}`: TYPE `SUBV` Subdivision · `MERG` Merge · `CORB` CorrectBoundaries · `CRPL` CreatePlot; CASE_NUMBER = `Transaction_ID` (characters other than letters, digits, `-`, `_` become `-`); DATE = `yyyyMMdd` of `Transaction_Date` as sent; at most 62 characters. Two different Transaction_IDs that map to the same name are refused with 409 rather than sharing a version. Codes live in `TYPE_CODES` in `server/src/modules/lais/domain/version-naming.ts` (the editor dialog's filter in `LaisTransactionsDialog.tsx` must match).

Field names are resolved case-insensitively from the live layer metadata; the API refuses to run (503) if the layer is not branch versioned, a field is missing, or the `case_`/`version_status` domains lack `Yes`/`VersionCreated`.

## KGL records table row (when a GIS editor starts editing)

After an editor successfully starts editing a LAIS transaction version, the web app calls `POST /api/lais-records/start-editing` with that full version name and edit-session ID. The authenticated API finds the accepted transaction in its ledger and creates its row in the same branch-version edit session in `kgl_records` (default `<FeatureServer>/2`, configurable with `LAIS_KGL_RECORDS_TABLE_URL`). This keeps the row in the transaction version; it is saved or discarded with the editor's other changes.

The row copies `transaction_id`, `transaction_type`, optional `transaction_status`, `transaction_date` (UTC), `case_ = Yes`, `validation_message`, `version_status = VersionCreated`, and the fully qualified `version_name`. It also sets the Parcel Fabric record `name` to the short version name and `recordeddate` to the transaction date; ArcGIS supplies its global ID. The table must be branch versioned and have the Parcel Fabric `name` and `globalid` fields. The endpoint is idempotent by `version_name`; once confirmed, the UI activates that record and hides **New record** for that version. It is restricted to signed-in users with feature-edit permission.

## Safety properties

- LAIS Plot transaction-field submissions use `applyEdits` with `gdbVersion` + `sessionID` as attribute-only **updates** of matched Plots; they do not add, delete or change geometry. The start-editing endpoint adds one Parcel Fabric record row in that same version and edit session. Neither operation reconciles or posts.
- **Only 201 means recorded.** Every other answer has `success: false`, `case: "No"`.
- **`Transaction_ID` is recorded once** (kept in the ledger, which also stores the version name). Sending it again → 409 `ALREADY_RECORDED`, nothing created, with the transaction as it stands in `data` (so a retry after a lost response still learns its version and stage). Same ID, different payload → 409 `DUPLICATE_TRANSACTION_ID`. A retry after a 5xx reuses the version created by the failed attempt and gets 201.
- **One open transaction per UPI.** A new Transaction_ID naming a parcel that another transaction holds → 409 `UPI_IN_TRANSACTION`, with `transactionId` naming the holder. A transaction holds its parcels while its version exists and its change is not in sde.DEFAULT; once GIS posts or removes the version, the parcel is free. The check and the recording happen one submission at a time, so two simultaneous transactions cannot both take a parcel.
- A failed edit stops the session with `saveEdits=false` and releases the read lock.
- Concurrent requests for the same `Transaction_ID` are serialised in-process.
- Every submission (accepted or rejected) is written to the audit log as `lais.transaction.submit`.

## Known limitations / decisions still open

- A UPI is free again once its transaction's version is posted or removed. One exception: a CorrectBoundaries posted in `version-only` mode without a record named after the version can't be seen as posted, so its UPI stays held until GIS deletes the version.
- Once a version is posted and a later transaction overwrites `transaction_id` on the same Plot, the earlier ID can no longer be found (it lives only in history/archive).
- The in-process lock assumes one API instance. Run a single instance, or add a shared lock, before scaling out.
- The service account owns the versions. To reconcile/post them, GIS editors need the Portal privilege to manage versions they don't own (version administrator), or an administrator does it.

## Deployment checklist

- Public HTTPS URL behind a reverse proxy; set `trust proxy` for that proxy so rate limits see the LAIS IP; allow-list LAIS's IPs at the firewall.
- `NODE_ENV=production` (also turns off `/api/docs` unless `API_DOCS=true`).
- `LAIS_API_KEY` ≥ 32 random characters, shared with LAIS out of band. `LAIS_ARCGIS_REFERER` = the API's public origin.
- Service account: can query Layer 17, create versions and edit in its own versions.
