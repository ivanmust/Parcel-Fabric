# HTTP client for Preview / Send Editing done (same endpoints as the web app).
# GET  /lais-editing/transactions/{id}/preview
# POST /lais-editing/transactions/{id}/editing-done
# Auth: X-API-Key (recommended for ArcGIS Pro) or Portal Bearer token.

import json
import os
import ssl
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass

_HERE = os.path.dirname(os.path.abspath(__file__))

DEFAULTS = {
    "api_base_url": "https://gis.qtglobal.rw/api",
    "portal_url": "https://gis.qtglobal.rw/portal",
    "client_origin": "http://localhost:5174",
    "api_key": "",
    "auth_mode": "ApiKey",
}


def load_config():
    cfg = dict(DEFAULTS)
    for name in ("config.json", "config.local.json"):
        path = os.path.join(_HERE, name)
        if not os.path.isfile(path):
            continue
        try:
            with open(path, encoding="utf-8-sig") as f:
                data = json.load(f)
            if isinstance(data, dict):
                for key, value in data.items():
                    if key in DEFAULTS and isinstance(value, str):
                        cfg[key] = value.strip()
        except (OSError, json.JSONDecodeError):
            pass
    return cfg


class LaisApiError(Exception):
    def __init__(self, status, message, code="http_error", details=None):
        Exception.__init__(self, message)
        self.status = status
        self.message = message
        self.code = code
        self.details = details


@dataclass
class Auth:
    portal_token: str = None
    api_key: str = None
    client_origin: str = None


def _ssl_context():
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except Exception:
        return ssl.create_default_context()




def normalize_api_base(url):
    """Require the Parcel Fabric Integration API root (.../api), not an ArcGIS FeatureServer URL."""
    u = (url or "").strip().rstrip("/")
    if not u:
        raise LaisApiError(400, "Parcel Fabric API base URL is required.", "invalid_url")
    low = u.lower()
    if "featureserver" in low or "/server/rest/services/" in low or "mapserver" in low or "parcelfabricserver" in low:
        raise LaisApiError(
            400,
            "Wrong URL: that is an ArcGIS service, not the Parcel Fabric API. Use https://gis.qtglobal.rw/api",
            "invalid_url",
        )
    if not (low.endswith("/api") or "/api/" in low + "/"):
        # allow host/api or host/something/api
        if low.rstrip("/").endswith("api"):
            pass
        else:
            raise LaisApiError(
                400,
                "API base URL must end with /api (example: https://gis.qtglobal.rw/api). You entered: %s" % u,
                "invalid_url",
            )
    # If user pasted .../api/lais-editing/..., trim to .../api
    marker = "/api/"
    idx = low.find(marker)
    if idx >= 0 and not low.endswith("/api"):
        u = u[: idx + 4]
    return u.rstrip("/")

def _join(base, path):
    return base.rstrip("/") + "/" + path.lstrip("/")


def request(api_base_url, path, auth, method="GET", body=None, timeout=120.0):
    url = _join(api_base_url, path)
    headers = {"Accept": "application/json", "User-Agent": "ParcelFabric-ProToolbox/1.0"}
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if auth.api_key:
        headers["X-API-Key"] = auth.api_key
    elif auth.portal_token:
        headers["Authorization"] = "Bearer " + auth.portal_token
        if auth.client_origin:
            headers["X-Client-Origin"] = auth.client_origin
    else:
        raise LaisApiError(401, "Provide an API key (config.json api_key) or sign in to Portal.", "auth_required")

    req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as res:
            raw = res.read().decode("utf-8") if res.length != 0 else ""
            if not raw:
                return res.status, None
            return res.status, json.loads(raw)
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            payload = {}
        error = payload.get("error") if isinstance(payload, dict) else None
        if isinstance(error, dict):
            raise LaisApiError(
                err.code,
                str(error.get("message") or ("Request failed (%s)" % err.code)),
                str(error.get("code") or "http_error"),
                error.get("details"),
            )
        raise LaisApiError(err.code, raw or ("Request failed (%s)" % err.code), "http_error")
    except urllib.error.URLError as err:
        raise LaisApiError(0, "Cannot reach the Parcel Fabric API at %s: %s" % (api_base_url, err.reason), "network_error")


def preview_editing_done(api_base_url, auth, transaction_id, edited_by=""):
    api_base_url = normalize_api_base(api_base_url)
    path = "/lais-editing/transactions/%s/preview" % urllib.parse.quote(transaction_id, safe="")
    if edited_by:
        path += "?edited_by=" + urllib.parse.quote(edited_by, safe="")
    try:
        _, data = request(api_base_url, path, auth)
        if not isinstance(data, dict):
            return {"payload": None, "problems": ["Unexpected preview response"], "warnings": []}
        warnings = list(data.pop("warnings", []) or [])
        return {"payload": data, "problems": [], "warnings": warnings}
    except LaisApiError as err:
        if err.code != "not_ready":
            raise
        details = err.details if isinstance(err.details, dict) else {}
        return {
            "payload": None,
            "problems": list(details.get("problems") or [err.message]),
            "warnings": list(details.get("warnings") or []),
        }


def send_editing_done(api_base_url, auth, transaction_id, edited_by=""):
    api_base_url = normalize_api_base(api_base_url)
    path = "/lais-editing/transactions/%s/editing-done" % urllib.parse.quote(transaction_id, safe="")
    body = {}
    if edited_by:
        body["edited_by"] = edited_by
    status, data = request(api_base_url, path, auth, method="POST", body=body)
    return status, data if isinstance(data, dict) else {}


def pro_username():
    """Best-effort signed-in Portal username from ArcGIS Pro."""
    try:
        from arcgis.gis import GIS
        me = GIS("pro").users.me
        if me and getattr(me, "username", None):
            return str(me.username)
    except Exception:
        pass
    try:
        import arcpy
        user = getattr(arcpy, "GetActivePortalUser", lambda: None)()
        if user is not None:
            name = getattr(user, "name", None) or getattr(user, "username", None) or str(user)
            if name and name not in ("None",):
                return str(name)
    except Exception:
        pass
    return ""


def generate_portal_token(portal_url, username, password, referer, expiration_minutes=60):
    url = _join(portal_url.rstrip("/"), "/sharing/rest/generateToken")
    form = urllib.parse.urlencode({
        "f": "json",
        "username": username,
        "password": password,
        "client": "referer",
        "referer": referer,
        "expiration": str(expiration_minutes),
    }).encode("utf-8")
    req = urllib.request.Request(url, data=form, headers={"Content-Type": "application/x-www-form-urlencoded"}, method="POST")
    with urllib.request.urlopen(req, timeout=30, context=_ssl_context()) as res:
        data = json.loads(res.read().decode("utf-8"))
    if not data.get("token"):
        message = (data.get("error") or {}).get("message") or json.dumps(data)
        raise LaisApiError(401, "Portal sign-in failed: %s" % message, "invalid_token")
    return str(data["token"])


def portal_token_from_pro():
    try:
        import arcpy
        info = arcpy.GetSigninToken()
        if info and info.get("token"):
            return str(info["token"]), (str(info["referer"]) if info.get("referer") else None)
    except Exception:
        pass
    try:
        from arcgis.gis import GIS
        gis = GIS("pro")
        token = getattr(getattr(gis, "_con", None), "token", None) or getattr(gis, "token", None)
        if token:
            return str(token), None
    except Exception as err:
        raise LaisApiError(401, "Could not read Portal token from ArcGIS Pro. Use ApiKey auth. (%s)" % err, "auth_required")
    raise LaisApiError(401, "ArcGIS Pro is not signed in to a Portal. Use ApiKey auth instead.", "auth_required")


def resolve_auth(mode, api_key="", portal_url="", username="", password="", client_origin=""):
    mode = (mode or "ApiKey").strip()
    if mode == "ApiKey":
        if not api_key.strip():
            raise LaisApiError(401, "API key is empty. Put api_key in config.json or paste it in the tool parameter.", "auth_required")
        return Auth(api_key=api_key.strip())
    if mode == "UsernamePassword":
        if not (portal_url and username and password and client_origin):
            raise LaisApiError(401, "Portal URL, username, password and Client origin are required.", "auth_required")
        token = generate_portal_token(portal_url.strip(), username.strip(), password, client_origin.strip())
        return Auth(portal_token=token, client_origin=client_origin.strip())
    token, referer = portal_token_from_pro()
    origin = client_origin.strip() or (referer.rstrip("/") if referer else None)
    return Auth(portal_token=token, client_origin=origin)


def format_preview(preview):
    lines = []
    problems = preview.get("problems") or []
    warnings = preview.get("warnings") or []
    payload = preview.get("payload")
    if problems:
        lines.append("Not ready to send:")
        for p in problems:
            lines.append("  - %s" % p)
    if warnings:
        lines.append("Warnings:")
        for w in warnings:
            lines.append("  - %s" % w)
    if not payload:
        return "\\n".join(lines) or "No preview."
    totals = payload.get("totals") or {}
    lines.append("Record:  %s" % payload.get("record_name"))
    lines.append("Version: %s" % payload.get("version_name"))
    lines.append("Type:    %s  |  %s" % (payload.get("Transaction_Type"), payload.get("Transaction_ID")))
    lines.append("Area:    %s sqm -> %s sqm" % (totals.get("parent_area_sqm"), totals.get("proposed_area_sqm")))
    parents = payload.get("parent_parcels") or []
    proposed = payload.get("proposed_parcels") or []
    lines.append("Replaced (%s):" % len(parents))
    for p in parents:
        lines.append("  %s  %s sqm" % (p.get("UPI") or "-", p.get("area_sqm")))
    lines.append("Proposed (%s):" % len(proposed))
    for p in proposed:
        upi = p.get("UPI") or "new: UPI at approval"
        lines.append("  %s  %s sqm  ref=%s" % (upi, p.get("area_sqm"), p.get("parcel_ref")))
    return "\\n".join(lines)


def format_send_result(status, body):
    done = body.get("editing_done") or {}
    warnings = body.get("warnings") or []
    st = done.get("status")
    lines = [
        "HTTP %s" % status,
        "Status:   %s" % st,
        "Event ID: %s" % done.get("event_id"),
        "Record:   %s" % done.get("record_name"),
        "Parcels:  %s" % done.get("parcels"),
    ]
    if done.get("last_message"):
        lines.append("Message:  %s" % done.get("last_message"))
    if done.get("last_result"):
        lines.append("Result:   %s" % done.get("last_result"))
    if warnings:
        lines.append("Warnings:")
        for w in warnings:
            lines.append("  - %s" % w)
    if st == "delivered":
        lines.append("Sent to LAIS. Waiting for registrar approval. Do not reconcile/post this version yourself.")
    elif st in ("sending", "retrying"):
        lines.append("Queued / retrying delivery to LAIS.")
    elif st == "refused":
        lines.append("LAIS refused the notification. Fix the issue and send again.")
    return "\\n".join(lines)
