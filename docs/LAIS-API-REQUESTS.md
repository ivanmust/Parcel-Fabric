# LAIS ↔ GIS API: request bodies to try

For the LAIS developer. It lists every call LAIS makes to the GIS API, with a body to copy, and the one call GIS makes to LAIS.

## The flow

```
1. LAIS creates the transaction (its own Transaction_ID)
2. LAIS  → GIS   POST /api/lais/transactions                 GIS creates the version
3. GIS editor edits in the web editor and presses Save
4. GIS   → LAIS  PUT  <LAIS endpoint>/transaction/processed  "editing done" (the LAIS endpoint)
5. Registrar decides in the LAIS admin portal
6. LAIS  → GIS   POST /api/lais/transactions/{id}/approve    GIS posts and returns the NEW UPIs
   or            POST /api/lais/transactions/{id}/reject     the editor revises and sends again
7. LAIS stores the returned UPIs and downloads the e-title
```

## Basics

| | |
|---|---|
| Base URL | `http://<GIS server address>:4001/api` (the address LAIS can reach; ask the GIS team) |
| Auth | Header `X-API-Key: <key>`. The GIS team sends it privately. It does not expire. Never put it in a URL. |
| Content type | `Content-Type: application/json` |
| Body size | At most 256 KB |
| Rate limit | 60 requests per minute on `/api/lais/*` (HTTP 429 beyond that) |
| Health check | `GET /api/health` (no key). Use it first to test the connection. |
| Interactive docs | `http://<GIS server address>:4001/api/docs` (Swagger, if enabled) |

Every response has the shape `{ "success": true|false, "case": "Yes"|"No", "message": "...", "data": {...} }`.
On failure it has `"errors": [{ "field", "code", "message" }]` and a `requestId`. Quote the `requestId` when you ask the GIS team for help.

---

## 1. Submit a transaction (LAIS → GIS)

`POST /api/lais/transactions`

### Subdivision (exactly one UPI)

```json
{
  "UPI": "4/03/11/01/4991",
  "Transaction_ID": "LAIS-SUB-2026-00125",
  "Transaction_Type": "Subdivision",
  "Transaction_Date": "2026-11-30T21:00:00+02:00",
  "Transaction_Status": "New"
}
```

### Merge (two or more neighbouring parcels, so use `UPIs`)

```json
{
  "UPIs": ["4/03/11/01/4991", "4/03/11/01/4992"],
  "Transaction_ID": "LAIS-MRG-2026-00031",
  "Transaction_Type": "Merge",
  "Transaction_Date": "2026-11-30T21:00:00+02:00"
}
```

### CorrectBoundaries (one or more parcels)

```json
{
  "UPI": "4/03/11/01/4991",
  "Transaction_ID": "LAIS-COR-2026-00007",
  "Transaction_Type": "CorrectBoundaries",
  "Transaction_Date": "2026-11-30T21:00:00+02:00"
}
```

### CreatePlot (zero or more parcels; a new plot needs no UPI)

```json
{
  "Transaction_ID": "LAIS-NEW-2026-00002",
  "Transaction_Type": "CreatePlot",
  "Transaction_Date": "2026-11-30T21:00:00+02:00"
}
```

### Field rules

| Field | Required | Rule |
|---|---|---|
| `UPI` **or** `UPIs` | by type | Send one or the other, never both. Format `province/district/sector/cell/number`, for example `1/02/13/02/1001`. At most 20 parcels, no duplicates. |
| `Transaction_ID` | yes | LAIS's own ID. It must start with a letter or digit and use only letters, digits and `. _ - : /`. |
| `Transaction_Type` | yes | `Subdivision`, `Merge`, `CorrectBoundaries` or `CreatePlot` (not case-sensitive). |
| `Transaction_Date` | yes | ISO 8601 **with a timezone**, for example `2026-11-30T21:00:00+02:00` or `...Z`. |
| `Transaction_Status` | no | `New`, `InProgress`, `Approved` or `Rejected`. |
| any other field | – | Rejected with `UNKNOWN_FIELD`. In particular, do **not** send `case`. GIS decides it. |

Parcels per type: Subdivision exactly 1 · Merge 2–20 (must be neighbours) · CorrectBoundaries 1–20 · CreatePlot 0–20.

### Success: HTTP 201

```json
{
  "success": true,
  "case": "Yes",
  "message": "Transaction validated and recorded in a GIS version for review. ...",
  "data": {
    "UPI": "4/03/11/01/4991",
    "UPIs": ["4/03/11/01/4991"],
    "Transaction_ID": "LAIS-SUB-2026-00125",
    "Transaction_Type": "Subdivision",
    "Transaction_Status": "New",
    "Transaction_Date": "2026-11-30T21:00:00+02:00",
    "case": "Yes",
    "validation_message": "Validated by the LAIS integration API",
    "version_name": "publisher.SUBV-LAIS-SUB-2026-00125-20261130",
    "version_status": "VersionCreated",
    "stage": "InReview",
    "result": null,
    "warnings": [],
    "updated_at": "2026-11-30T20:12:25.830Z"
  }
}
```

Keep the `Transaction_ID`. Every later call uses it. Sending the same payload again is safe: the GIS answers 409 `ALREADY_RECORDED` and returns the transaction as it stands.

### Failure responses

| HTTP | `code` | Meaning |
|---|---|---|
| 401 | – | Missing or wrong `X-API-Key` |
| 422 | `REQUIRED_FIELD`, `INVALID_TYPE`, `INVALID_FORMAT`, `UNKNOWN_FIELD`, `TOO_LONG` | A field is missing or malformed. `errors[].field` names it. |
| 422 | `INVALID_UPI_FORMAT`, `DUPLICATE_UPI`, `CONFLICTING_FIELDS` | UPI problems (wrong shape, listed twice, or both `UPI` and `UPIs` sent) |
| 422 | `INVALID_TRANSACTION_TYPE`, `INVALID_TRANSACTION_STATUS`, `INVALID_DATE` | Value not allowed |
| 422 | `SUBDIVISION_NEEDS_ONE_UPI`, `MERGE_NEEDS_TWO_UPIS` | Wrong number of parcels for the type |
| 422 | `PARCEL_NOT_FOUND`, `UPI_NOT_UNIQUE`, `NOT_NEIGHBOURS` | The parcel does not exist, is duplicated in GIS, or the merge parcels do not touch |
| 422 | `UPI_EXPIRED` | The parcel was already replaced. `replacedBy[]` lists the current UPIs. |
| 409 | `ALREADY_RECORDED` | This `Transaction_ID` was already accepted. `data` is the transaction. |
| 409 | `DUPLICATE_TRANSACTION_ID` | GIS holds more than one record for this ID. Contact the GIS team. |
| 409 | `UPI_IN_TRANSACTION` | The parcel is in another open transaction (`transactionId` names it). Wait until that one is Posted or Closed. |
| 502 | – | GIS (ArcGIS) is unavailable. Retry the **same** payload later. |

---

## 2. Read transactions (LAIS → GIS)

### One transaction

`GET /api/lais/transactions/LAIS-SUB-2026-00125`: no body. Returns the same `data` object as above. 404 if GIS does not know the ID.

`stage` tells you where it is:
- `InReview`: not in the official data yet.
- `Posted`: in the official data (approved and posted).
- `Closed`: the version was removed without posting.

After posting, `data.result` holds the resulting parcels with their UPIs, the retired parcels and the Parcel Fabric record.

### List, for polling

`GET /api/lais/transactions?updatedSince=2026-11-30T00:00:00Z&stage=InReview&limit=100`

| Query parameter | Rule |
|---|---|
| `updatedSince` | ISO 8601 with timezone. Pass the previous response's `next_updated_since`. |
| `stage` | `InReview`, `Posted` or `Closed` |
| `limit` | 1–200, default 100 |

Response `data`: `{ "transactions": [...], "has_more": false, "next_updated_since": "..." }`.

### What the version changed (optional, for review)

`GET /api/lais/transactions/LAIS-SUB-2026-00125/changes?geometry=true`: lists what the version changed compared with the official data. `geometry=true` adds GeoJSON in EPSG:4326.

---

## 3. "Editing done" (GIS → LAIS): the endpoint LAIS provides

When the GIS editor presses Save, GIS sends this to the LAIS endpoint:

```
PUT http://192.168.160.188:8000/transaction/processed
Content-Type: application/json
X-API-Key: <LAIS's key for this endpoint>
X-GIS-Event-Id: ff33ea20-67d0-482a-999b-77e2484985c1
X-GIS-Event-Type: editing.completed
```

```json
{
  "event_id": "ff33ea20-67d0-482a-999b-77e2484985c1",
  "event_type": "editing.completed",
  "sent_at": "2026-11-30T20:12:30.673Z",
  "Transaction_ID": "LAIS-SUB-2026-00125",
  "Transaction_Type": "Subdivision",
  "version_name": "publisher.SUBV-LAIS-SUB-2026-00125-20261130",
  "record_name": "SUBV-LAIS-SUB-2026-00125-20261130",
  "edited_by": "publisher",
  "parent_parcels": [
    {
      "UPI": "4/03/11/01/4991",
      "area_sqm": 33.27,
      "province": "Western", "district": "Nyabihu", "sector": "Rugera", "cell": "Gakoro", "village": "Kintore"
    }
  ],
  "proposed_parcels": [
    {
      "parcel_ref": "{30094E53-D437-4412-866C-C7F6CB1B35B9}",
      "UPI": null,
      "area_sqm": 19.12,
      "province": "Western", "district": "Nyabihu", "sector": "Rugera", "cell": "Gakoro", "village": "Kintore",
      "geometry": { "type": "Polygon", "coordinates": [[[29.5, -1.7], [29.5, -1.71], [29.51, -1.71], [29.5, -1.7]]] }
    },
    {
      "parcel_ref": "{CF701040-0FA6-46C0-AFEF-17BB26354AC8}",
      "UPI": null,
      "area_sqm": 14.15,
      "province": "Western", "district": "Nyabihu", "sector": "Rugera", "cell": "Gakoro", "village": "Kintore",
      "geometry": { "type": "Polygon", "coordinates": [[[29.5, -1.7], [29.51, -1.7], [29.51, -1.71], [29.5, -1.7]]] }
    }
  ],
  "totals": { "parent_area_sqm": 33.27, "proposed_area_sqm": 33.27 }
}
```

- The new parcels have `"UPI": null`. GIS assigns the UPIs at approval. Identify each parcel by `parcel_ref`.
- **Keep `event_id`.** It is the id of this piece of work, and approve or reject must send it back.
- The `geometry` coordinates above are shortened placeholders. Real polygons have all their vertices.

How GIS reads LAIS's answer:

| LAIS answers | GIS does |
|---|---|
| any 2xx | Delivered. Never sent again. |
| 408, 429, 5xx, timeout, no connection | Retries with the **same** `event_id` after 1, 5 and 15 minutes, then hourly for 24 hours. Make the endpoint safe to receive the same `event_id` twice. |
| any other 4xx (400, 401, 404…) | Refused. Not retried. The editor sees "LAIS refused it" with LAIS's `message`. |

LAIS's reply body can be any JSON. If it has a `message`, GIS shows that to the editor.

---

## 4. Approve (LAIS → GIS): returns the new UPIs

`POST /api/lais/transactions/LAIS-SUB-2026-00125/approve`

```json
{
  "approved_by": "Registrar Name"
}
```

| Field | Required | Rule |
|---|---|---|
| `event_id` | no | The UUID from the editing-done notification. When left out, GIS approves the latest work it sent. When given, it must be the latest one. |
| `approved_by` | no | The registrar who approved, up to 100 characters. Recorded as `LAIS` when left out. The whole body may be left out too: GIS then approves the latest work it sent, approved by `LAIS`. |
| `cell` | no | The new UPIs always follow the parent parcels' UPI (its `province/district/sector/cell` prefix), and this field is ignored then. It is used only when the parents cannot decide (a Merge across cells, or no parent), a UPI prefix such as `1/02/13/02`. |

GIS assigns the new UPIs, posts the version to the official data and answers HTTP 200. `data` is the transaction (as in section 1, with `stage` `Posted`) plus:

```json
"approval": {
  "event_id": "ff33ea20-67d0-482a-999b-77e2484985c1",
  "status": "approved",
  "approved_by": "Registrar Name",
  "approved_at": "2026-11-30T20:30:00.000Z",
  "cell": "4/03/11/01",
  "upis": [
    { "parcel_ref": "{30094E53-D437-4412-866C-C7F6CB1B35B9}", "UPI": "4/03/11/01/5001" },
    { "parcel_ref": "{CF701040-0FA6-46C0-AFEF-17BB26354AC8}", "UPI": "4/03/11/01/5002" }
  ]
}
```

Match each `parcel_ref` with the one in the editing-done notification, and store its `UPI` in the LAIS database. The values above are an illustration of the format. They are not real UPIs.

**Approving posts to the official data and cannot be undone through this API. Try it only with a transaction meant for testing.**

It is safe to repeat after a failure: GIS reuses the same UPIs. Approving something already approved answers 409 `ALREADY_APPROVED` and returns the UPIs again in `data`.

| HTTP | `code` | Meaning |
|---|---|---|
| 409 | `NOT_SUBMITTED` | The editor has not pressed Save yet (no editing-done sent) |
| 409 | `EVENT_MISMATCH` | `event_id` is not the latest work. `latest_event_id` is in `data`. Decide on that one. |
| 409 | `ALREADY_REJECTED` | This work was rejected. Wait for the revised work and its new `event_id`. |
| 409 | `CELL_REQUIRED` | The parent UPIs do not give one cell (several cells, or no parent) and GIS cannot tell. Approve again with `"cell"`. `data.cells` lists the options. |
| 409 | `CHANGED_SINCE_SUBMISSION` | The editor changed the work after sending it. Wait for the new notification. |
| 409 | `RECONCILE_CONFLICT` | The version conflicts with changes in the official data. The editor must reconcile and send again. Nothing was posted. |
| 409 | `VERSION_IN_USE` | An editor has the version open. Try again in a few minutes. Nothing was posted. |
| 409 | `ALREADY_POSTED`, `VERSION_GONE`, `NOT_READY`, `APPROVAL_IN_PROGRESS` | See `message` |
| 422 | `INVALID_EVENT_ID`, `INVALID_CELL`, `REQUIRED`, `TOO_LONG`, `UNKNOWN_FIELD` | Body problem. `errors[].field` names it. |
| 404 | `NOT_FOUND` | GIS has no transaction with this ID |

---

## 5. Reject (LAIS → GIS)

`POST /api/lais/transactions/LAIS-SUB-2026-00125/reject`

```json
{
  "event_id": "ff33ea20-67d0-482a-999b-77e2484985c1",
  "rejected_by": "Registrar Name",
  "reason": "The boundary overlaps the neighbouring plot."
}
```

| Field | Required | Rule |
|---|---|---|
| `event_id` | yes | The UUID from the latest editing-done notification |
| `rejected_by` | yes | Up to 100 characters |
| `reason` | yes | Up to 1000 characters. The editor reads it. |

Success is HTTP 200:

```json
{
  "success": true,
  "case": "Yes",
  "message": "Rejection recorded. The GIS editor will revise the work and send it again.",
  "data": {
    "Transaction_ID": "LAIS-SUB-2026-00125",
    "rejection": {
      "event_id": "ff33ea20-67d0-482a-999b-77e2484985c1",
      "rejected_by": "Registrar Name",
      "rejected_at": "2026-11-30T20:12:30.703Z",
      "reason": "The boundary overlaps the neighbouring plot."
    }
  }
}
```

The editor revises and presses Save again, and GIS sends a **new** `event_id`. A rejected work cannot be approved. Errors are as in section 4 (`NOT_SUBMITTED`, `EVENT_MISMATCH`, `ALREADY_REJECTED`, `APPROVAL_IN_PROGRESS`, 404 `NOT_FOUND`).

---

## Try it with curl

```bash
# 0. Is GIS reachable? (no key)
curl http://<GIS>:4001/api/health

# 1. Submit
curl -X POST http://<GIS>:4001/api/lais/transactions \
  -H "X-API-Key: <key>" -H "Content-Type: application/json" \
  -d '{"UPI":"4/03/11/01/4991","Transaction_ID":"LAIS-SUB-2026-00125","Transaction_Type":"Subdivision","Transaction_Date":"2026-11-30T21:00:00+02:00"}'

# 2. Check it
curl http://<GIS>:4001/api/lais/transactions/LAIS-SUB-2026-00125 -H "X-API-Key: <key>"

# 3. After the GIS editor presses Save and LAIS receives editing.completed:
curl -X POST http://<GIS>:4001/api/lais/transactions/LAIS-SUB-2026-00125/reject \
  -H "X-API-Key: <key>" -H "Content-Type: application/json" \
  -d '{"event_id":"<event_id from the notification>","rejected_by":"Registrar","reason":"test"}'
```

## Notes for the LAIS team

- Do not use a Portal username or password. The API key is the only credential for these calls.
- Use only UPIs of parcels that exist in GIS. `PARCEL_NOT_FOUND` means GIS does not have that UPI.
- A parcel can be in one open transaction at a time.
- Dates always carry a timezone (`+02:00` or `Z`).
- GIS must be reachable from LAIS's network on port 4001 (a route and a firewall rule). The GIS team confirms the address.
- Plain `http` sends the key and parcel data unencrypted. Ask the GIS team for `https` before production.
