import type Extent from "@arcgis/core/geometry/Extent.js";
import type { VersionIdentifier } from "@arcgis/core/versionManagement/support/jsonTypes.js";
import { useApp } from "../../stores/appStore";
import { useEditing } from "../../stores/editingStore";
import { layerRegistry } from "../layers/layerRegistry";
import { asShownOnMap, sqlList } from "../layers/query";
import { getMapController } from "../map/MapController";
import { withinParcels } from "../search/parcelSearch";
import { selectionService } from "../selection/selectionService";
import { describeArcGISError } from "../../services/arcgis/serviceMetadata";
import { versionSession } from "./versionSession";
import { permittedWork, type TransactionScope } from "./transactionRules";

/**
 * Zoom to the parcel(s) a LAIS transaction was started for and select them, so the editor never has to search
 * for them. "none": the transaction names no existing parcel (a CreatePlot); "missing": they are not on the map
 * in this version (already retired, or not there).
 */
export async function zoomToTransactionParcels(scope: TransactionScope): Promise<"zoomed" | "none" | "missing"> {
  const info = layerRegistry.byRole("parcel-polygon");
  const view = getMapController().view;
  if (!scope.upis.length) return "none";
  if (!info || !view) return "missing";
  await info.layer.load();
  const found = await info.layer.queryFeatures(
    asShownOnMap(info.layer, {
      where: `name IN (${sqlList(scope.upis)})`,
      outFields: [info.layer.objectIdField, "name"],
      returnGeometry: true,
      outSpatialReference: view.spatialReference,
      num: Math.max(scope.upis.length, 1) * 2,
    }),
  );
  const shown = found.features.filter((g) => g.geometry?.extent);
  if (!shown.length) return "missing";
  const extent = shown.map((g) => g.geometry!.extent as Extent).reduce((all, e) => all.union(e));
  selectionService.apply(
    info.layer,
    shown.map((g) => g.attributes[info.layer.objectIdField] as number),
    "new",
  );
  await view.goTo(withinParcels(extent.clone()), { duration: 700 }).catch(() => undefined);
  const missing = scope.upis.filter((u) => !shown.some((g) => g.attributes.name === u));
  if (missing.length) useApp.getState().notify("warning", "Parcel not on the map", `${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} not a current parcel in this version.`);
  return "zoomed";
}

/** Bring the map and the Editing panel to the front. */
function showMapAndEditing() {
  const app = useApp.getState();
  app.setTool("explore");
  app.setPref("leftPanel", "editing");
  app.setPref("leftOpen", true);
  getMapController().view?.focus();
}

/**
 * "Switch to this version", all in one go:
 *  1. switch to the version (reading the LAIS transaction it belongs to, if any);
 *  2. close the version windows;
 *  3. go to the map;
 *  and, for a LAIS transaction's version:
 *  4. zoom to the transaction's UPI;
 *  5. start editing, which creates the transaction's Parcel Fabric record;
 *  6. make that record the active one (the Editing panel lists it);
 *  7. leave the editor ready to do the transaction's work, and only that (transactionScope).
 *
 * A failure in 1 is thrown: the version window is still open to show it. Later steps never undo the switch:
 * they report what could not be done and leave the editor where it is.
 */
export async function openVersion(target: VersionIdentifier): Promise<void> {
  await versionSession.switchTo(target);
  useEditing.getState().patch({ versionDialogOpen: false });
  showMapAndEditing();

  const scope = useEditing.getState().transactionScope;
  if (!scope) return;
  const app = useApp.getState();

  try {
    const zoomed = await zoomToTransactionParcels(scope);
    if (zoomed === "none") app.notify("info", "New plot", `${scope.transactionId} creates a new plot: draw it where it belongs.`);
  } catch (e) {
    app.notify("warning", "Could not zoom to the parcel", describeArcGISError(e));
  }

  const check = versionSession.canEditCurrentVersion();
  if (!check.ok) {
    app.notify("info", "Read-only", check.reason);
    return;
  }
  try {
    await versionSession.startEditing();
  } catch (e) {
    app.notify("warning", "Could not start editing", (e as Error).message);
    return;
  }
  const record = useEditing.getState().activeRecord;
  if (record) {
    app.notify("success", `Ready: ${scope.type} ${scope.transactionId}`, `Record ${record.name} is active. You may ${permittedWork(scope)}${scope.upis.length ? ` (${scope.upis.join(", ")})` : ""}.`);
  } else {
    app.notify("warning", "No record", "The transaction's record could not be created; see the log. Nothing can be edited until it exists.");
  }
}
