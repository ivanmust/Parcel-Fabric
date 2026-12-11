# ArcGIS Pro: Preview / Send “Editing done”

## Correct parameter values

| Parameter | Correct value |
|---|---|
| **Parcel Fabric API base URL** | `https://gis.qtglobal.rw/api` |
| **Authentication** | `ApiKey` |
| **API key** | same as server `LAIS_API_KEY` (filled from `config.json`) |
| **Edited by** | your Portal username (e.g. `publisher`) — **required**; LAIS rejects empty |
| **Client origin** | leave empty when using ApiKey |
| **Portal URL / username / password** | leave empty when using ApiKey |
| **Transaction_ID** | e.g. `TRN14885936` |

The API must accept `{ "edited_by": "..." }` on Send (server change in this repo). Redeploy/restart the Parcel Fabric API on `gis.qtglobal.rw` before ApiKey+Edited by works in production.

### Wrong (what caused your error)

| Do not use | Why |
|---|---|
| `https://gis.qtglobal.rw/server/rest/services/ParcelFabric_POC/FeatureServer/...` | That is ArcGIS Server, not the Parcel Fabric API |
| `https://lais.qtsoftwareltd.com/transaction/processed` in Client origin | That is the LAIS webhook, not APP_ORIGINS |

## Use

1. Refresh the toolbox in Catalog (or remove and add again).
2. **Preview Editing done** with API = `https://gis.qtglobal.rw/api` and your Transaction_ID.
3. **Send Editing done** with the same values; tick confirmation.
4. Do not reconcile/post after a successful send.
