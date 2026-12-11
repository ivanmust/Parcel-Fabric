# ArcGIS Pro toolbox: Preview and Send Editing done to LAIS (same as the web app).
# Catalog > Toolboxes > Add Toolbox > LaisEditingDone.pyt

import os
import sys

import arcpy

_TOOLBOX_DIR = os.path.dirname(os.path.abspath(__file__))
if _TOOLBOX_DIR not in sys.path:
    sys.path.insert(0, _TOOLBOX_DIR)

import lais_api

_CFG = lais_api.load_config()


def _params():
    api_url = arcpy.Parameter(
        displayName="Parcel Fabric API base URL (must be .../api, NOT FeatureServer)",
        name="api_base_url",
        datatype="GPString",
        parameterType="Required",
        direction="Input",
    )
    api_url.value = _CFG.get("api_base_url") or "https://gis.qtglobal.rw/api"

    auth_mode = arcpy.Parameter(
        displayName="Authentication",
        name="auth_mode",
        datatype="GPString",
        parameterType="Required",
        direction="Input",
    )
    auth_mode.filter.type = "ValueList"
    auth_mode.filter.list = ["ApiKey", "ProSession", "UsernamePassword"]
    auth_mode.value = _CFG.get("auth_mode") or "ApiKey"

    api_key = arcpy.Parameter(
        displayName="API key (LAIS_API_KEY)",
        name="api_key",
        datatype="GPStringHidden",
        parameterType="Optional",
        direction="Input",
    )
    api_key.value = _CFG.get("api_key") or ""

    edited_by = arcpy.Parameter(
        displayName="Edited by (Portal username — required for ApiKey)",
        name="edited_by",
        datatype="GPString",
        parameterType="Required",
        direction="Input",
    )
    edited_by.value = _CFG.get("edited_by") or lais_api.pro_username() or ""

    client_origin = arcpy.Parameter(
        displayName="Client origin (leave empty for ApiKey)",
        name="client_origin",
        datatype="GPString",
        parameterType="Optional",
        direction="Input",
    )
    client_origin.value = _CFG.get("client_origin") or ""

    portal_url = arcpy.Parameter(
        displayName="Portal URL (UsernamePassword only)",
        name="portal_url",
        datatype="GPString",
        parameterType="Optional",
        direction="Input",
    )
    portal_url.value = _CFG.get("portal_url") or ""

    username = arcpy.Parameter(
        displayName="Portal username (UsernamePassword only)",
        name="username",
        datatype="GPString",
        parameterType="Optional",
        direction="Input",
    )

    password = arcpy.Parameter(
        displayName="Portal password (UsernamePassword only)",
        name="password",
        datatype="GPStringHidden",
        parameterType="Optional",
        direction="Input",
    )

    txn = arcpy.Parameter(
        displayName="Transaction_ID",
        name="transaction_id",
        datatype="GPString",
        parameterType="Required",
        direction="Input",
    )

    return [api_url, auth_mode, api_key, edited_by, client_origin, portal_url, username, password, txn]


def _resolve(parameters):
    return lais_api.resolve_auth(
        mode=parameters[1].valueAsText or "ApiKey",
        api_key=parameters[2].valueAsText or "",
        client_origin=parameters[4].valueAsText or "",
        portal_url=parameters[5].valueAsText or "",
        username=parameters[6].valueAsText or "",
        password=parameters[7].valueAsText or "",
    )


def _edited_by(parameters):
    return (parameters[3].valueAsText or "").strip()


class Toolbox(object):
    def __init__(self):
        self.label = "LAIS Editing Done"
        self.alias = "laiseditingdone"
        self.tools = [PreviewEditingDone, SendEditingDone]


class PreviewEditingDone(object):
    def __init__(self):
        self.label = "Preview Editing done"
        self.description = (
            "Shows what GIS would send to LAIS for this Transaction_ID. Sends nothing. "
            "Save edits in the transaction version first and stop editing."
        )
        self.canRunInBackground = False

    def getParameterInfo(self):
        return _params()

    def isLicensed(self):
        return True

    def updateParameters(self, parameters):
        return

    def updateMessages(self, parameters):
        return

    def execute(self, parameters, messages):
        api_base = (parameters[0].valueAsText or "").strip()
        edited_by = _edited_by(parameters)
        txn = (parameters[8].valueAsText or "").strip()
        arcpy.AddMessage("API: %s" % api_base)
        arcpy.AddMessage("Transaction_ID: %s" % txn)
        arcpy.AddMessage("Edited by: %s" % edited_by)
        if not edited_by:
            arcpy.AddError("Edited by is required (LAIS rejects an empty editor). Enter your Portal username.")
            return
        try:
            auth = _resolve(parameters)
            preview = lais_api.preview_editing_done(api_base, auth, txn, edited_by)
        except lais_api.LaisApiError as err:
            arcpy.AddError("[%s] %s" % (err.code, err.message))
            return
        except Exception as err:
            arcpy.AddError("Unexpected error: %s" % err)
            return

        for line in lais_api.format_preview(preview).splitlines():
            arcpy.AddMessage(line)
        if preview.get("problems"):
            arcpy.AddError("Not ready to send. Fix the problems above, save, then preview again.")
        elif preview.get("warnings"):
            arcpy.AddWarning("There are warnings; review them before Send Editing done.")
        else:
            arcpy.AddMessage("Ready to send. Run Send Editing done when you are satisfied.")


class SendEditingDone(object):
    def __init__(self):
        self.label = "Send Editing done"
        self.description = (
            "Sends finished work to LAIS for registrar approval (same as the web app). "
            "Do not reconcile/post the version yourself afterwards."
        )
        self.canRunInBackground = False

    def getParameterInfo(self):
        confirm = arcpy.Parameter(
            displayName="I confirm edits are saved and ready for the registrar",
            name="confirm",
            datatype="GPBoolean",
            parameterType="Required",
            direction="Input",
        )
        confirm.value = False
        return _params() + [confirm]

    def isLicensed(self):
        return True

    def updateParameters(self, parameters):
        return

    def updateMessages(self, parameters):
        return

    def execute(self, parameters, messages):
        api_base = (parameters[0].valueAsText or "").strip()
        edited_by = _edited_by(parameters)
        txn = (parameters[8].valueAsText or "").strip()
        if not bool(parameters[9].value):
            arcpy.AddError("Tick the confirmation box after you have saved all edits.")
            return
        if not edited_by:
            arcpy.AddError("Edited by is required (LAIS rejects an empty editor). Enter your Portal username.")
            return

        arcpy.AddMessage("API: %s" % api_base)
        arcpy.AddMessage("Transaction_ID: %s" % txn)
        arcpy.AddMessage("Edited by: %s" % edited_by)
        try:
            auth = _resolve(parameters)
            preview = lais_api.preview_editing_done(api_base, auth, txn, edited_by)
            arcpy.AddMessage(lais_api.format_preview(preview))
            if preview.get("problems"):
                arcpy.AddError("Not ready to send. Fix the problems, save, then try again.")
                return
            status, body = lais_api.send_editing_done(api_base, auth, txn, edited_by)
        except lais_api.LaisApiError as err:
            arcpy.AddError("[%s] %s" % (err.code, err.message))
            if isinstance(err.details, dict) and err.details.get("problems"):
                for p in err.details["problems"]:
                    arcpy.AddError("  - %s" % p)
            return
        except Exception as err:
            arcpy.AddError("Unexpected error: %s" % err)
            return

        for line in lais_api.format_send_result(status, body).splitlines():
            arcpy.AddMessage(line)
        done = (body.get("editing_done") or {}).get("status")
        if done == "refused":
            arcpy.AddError("LAIS refused the notification.")
        elif done == "failed":
            arcpy.AddError("Delivery failed.")
        elif done == "delivered":
            arcpy.AddMessage("Done.")
        else:
            arcpy.AddWarning("Notification status is '%s'." % done)
