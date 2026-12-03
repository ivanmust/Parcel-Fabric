import esriConfig from "@arcgis/core/config.js";
import { readRequestParam, urlPattern, type RequestParamsSource } from "../../utils/requestParams";
import { useApp } from "../../stores/appStore";
import { audit } from "../../services/audit/audit";
import { editRequestProblem, type FeatureJson, type LayerEdits } from "./transactionScope";
import { useEditing } from "../../stores/editingStore";

/**
 * Holds every edit in a LAIS transaction's version to the transaction (see transactionRules): its type and its
 * UPIs. It checks each applyEdits request just before it is sent, whichever way the edit is made: the Editor's
 * attribute form or tools, the attribute table, the Parcel Fabric dialogs. A refused request is never sent.
 *
 * Nothing is checked in any other version. Nothing is changed in a request; it is sent as is or refused.
 */
interface ServiceLayerEdits {
  id?: number;
  adds?: FeatureJson[];
  updates?: FeatureJson[];
  deletes?: unknown[];
}

const parseJson = <T,>(text: string | null): T | null => {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

/** `deletes` is "1,2,3" in a layer request and an array in a service request; global ids are not used here. */
function objectIds(raw: unknown): number[] | null {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? (raw.trim().startsWith("[") ? (parseJson<unknown[]>(raw) ?? [NaN]) : raw.split(",").filter((s) => s.trim())) : raw == null ? [] : [NaN];
  const ids = list.map((v) => Number(v));
  return ids.every((id) => Number.isInteger(id)) ? ids : null;
}

const toLayerEdits = (e: { adds?: FeatureJson[] | null; updates?: FeatureJson[] | null; deletes?: unknown }): LayerEdits => ({ adds: e.adds ?? [], updates: e.updates ?? [], deletes: objectIds(e.deletes) });

let installed = false;

/** Install once, for the Parcel Fabric FeatureServer URL (…/FeatureServer). */
export function installTransactionGuard(featureServerUrl: string) {
  if (installed) return;
  installed = true;
  const root = urlPattern(featureServerUrl);
  const layerUrl = new RegExp(`^${root}/(\\d+)/applyEdits`, "i");
  esriConfig.request.interceptors?.push({
    urls: new RegExp(`^${root}(?:/(\\d+))?/applyEdits/?$`, "i"),
    before: async (params) => {
      // Cheap exit for every edit outside a LAIS transaction's version.
      if (!useEditing.getState().transactionScope) return;
      const options = params.requestOptions as RequestParamsSource;
      const layerId = layerUrl.exec(params.url)?.[1];
      let requests: { layerId: number; edits: LayerEdits }[];
      if (layerId !== undefined) {
        requests = [
          {
            layerId: Number(layerId),
            edits: toLayerEdits({ adds: parseJson<FeatureJson[]>(readRequestParam(options, "adds")), updates: parseJson<FeatureJson[]>(readRequestParam(options, "updates")), deletes: readRequestParam(options, "deletes") }),
          },
        ];
      } else {
        const edits = parseJson<ServiceLayerEdits[]>(readRequestParam(options, "edits"));
        if (!edits) return reject("This edit could not be checked against the LAIS transaction of this version, so it was not sent.");
        requests = edits.map((e) => ({ layerId: Number(e.id), edits: toLayerEdits(e) }));
      }
      for (const r of requests) {
        const problem = await editRequestProblem(r.layerId, r.edits);
        if (problem) return reject(problem, r.layerId);
      }
      return;
    },
  });
}

function reject(problem: string, layerId?: number): Error {
  useApp.getState().notify("danger", "Edit not allowed in this version", `${problem} Nothing was sent to the server.`);
  audit("lais.edit-refused", "failure", useEditing.getState().current?.name, { layerId, reason: problem });
  return new Error(problem);
}
