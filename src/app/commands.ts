import { getMapController } from "../gis/map/MapController";
import { useApp } from "../stores/appStore";
import { useEditing } from "../stores/editingStore";
import { versionSession } from "../gis/version-management/versionSession";
import { selectionService } from "../gis/selection/selectionService";
import { editorBridge, isEditorWorkflowActive } from "../gis/editing/editorBridge";
import type { MapTool } from "../types/app";
import { parcelFabricService } from "../gis/parcel-fabric/parcelFabricService";
import { manualSplit } from "../gis/parcel-fabric/manualSplit";
import { layerRegistry } from "../gis/layers/layerRegistry";
import { assertParcelOperation, commandProblem } from "../gis/version-management/transactionScope";
import { isLaisVersionName } from "../gis/version-management/laisVersions";
import { sendEditingDoneAfterSave } from "../services/lais/editingDoneOnSave";
import { afterSaveNotice, type AfterSaveOutcome } from "../services/lais/editingDoneNotice";

const onlyParcelsSelected = (selection: { layerKey: string }[]) =>
  selection.length === 1 && parcelFabricService.isParcelLayer(selection[0]!.layerKey);

const selectedParcelIds = () => {
  const info = layerRegistry.byRole("parcel-polygon");
  return info ? selectionService.getIds(info) : [];
};

/** Commands that need a confirmation dialog are raised as events and handled by <EditCommandDialogs/>. */
export function requestConfirm(kind: "delete-selected" | "discard" | "stop-editing" | "start-default") {
  window.dispatchEvent(new CustomEvent("ps:confirm", { detail: kind }));
}

async function guarded(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    useApp.getState().notify("warning", label, (e as Error).message);
  }
}

/** Save; on a LAIS transaction's version, then tell LAIS the edits are done. */
async function saveAndSendEditingDone(versionName: string | null) {
  const lais = useApp.getState().config?.features?.laisEditingDone && isLaisVersionName(versionName);
<<<<<<< HEAD
  if (!lais || !versionName) return;
  try {
    const notice = afterSaveNotice(await sendEditingDoneAfterSave(versionName));
    if (notice) useApp.getState().notify(notice.kind, notice.title, notice.message);
  } catch (e) {
    useApp.getState().notify("warning", "Saved, but Edits done failed", (e as Error).message);
=======
  if (!lais || !versionName) {
    await versionSession.save();
    return;
>>>>>>> 737836b146f8b489697b5618c8cc366c5760b72e
  }
  // The server reads the saved version, which it cannot do while this browser holds the edit lock:
  // send between the save and the restart of the edit session.
  const outcome = await versionSession.saveThen(
    async (): Promise<AfterSaveOutcome> => {
      try {
        return await sendEditingDoneAfterSave(versionName);
      } catch (e) {
        return { kind: "failed", transactionId: versionName, message: (e as Error).message };
      }
    },
  );
  const notice = afterSaveNotice(outcome);
  if (notice) useApp.getState().notify(notice.kind, notice.title, notice.message);
}

/** Every toolbar button and keyboard shortcut dispatches through here. */
export function runCommand(id: string): void {
  const app = useApp.getState();
  const ed = useEditing.getState();
  const ctrl = getMapController();
  const setTool = (t: MapTool) => app.setTool(app.tool === t && t !== "explore" ? "explore" : t);
  const editing = ed.session === "editing";

  switch (id) {
    case "explore":
    case "pan":
    case "measure-distance":
    case "measure-area":
    case "coordinate-info":
    case "select-click":
    case "select-rectangle":
    case "select-polygon":
    case "select-lasso":
      setTool(id);
      break;
    case "zoom-in":
      ctrl.zoomBy(2);
      break;
    case "zoom-out":
      ctrl.zoomBy(0.5);
      break;
    case "back":
      void ctrl.goBack();
      break;
    case "forward":
      void ctrl.goForward();
      break;
    case "full":
      if (!ctrl.serviceExtent) app.notify("warning", "Full extent unavailable", "The Parcel Fabric service extent has not loaded.");
      else void ctrl.goToFullExtent();
      break;
    case "locate":
      ctrl.locate().catch((e: Error) => app.notify("warning", "Location unavailable", e.message));
      break;
    case "goto":
      app.setDialog("goTo", true);
      break;

    // ---- selection
    case "select-attributes":
      ed.patch({ selectByAttributesOpen: true });
      break;
    case "select-location":
      ed.patch({ selectByLocationOpen: true });
      break;
    case "clear-selection":
      // Modify / split / merge work on the selected features: close them too, so the Editor is not
      // left editing a feature that no longer looks selected. A create in progress is kept.
      void editorBridge.cancelSelectionWorkflow();
      selectionService.clear();
      // A feature highlighted by identify or a search looks selected too: clear it and its details.
      ctrl.clearHighlight();
      if (app.properties.kind === "features") app.showProperties({ kind: "none" });
      break;

    // ---- edit session
    case "toggle-editing":
      if (editing) requestConfirm("stop-editing");
      else if (ed.current && ed.defaultVersion && ed.current.guid === ed.defaultVersion.guid) requestConfirm("start-default");
      else void guarded("Cannot start editing", () => versionSession.startEditing());
      break;
    case "save":
      if (editing) void guarded("Save failed", () => saveAndSendEditingDone(ed.current?.name ?? null));
      break;
    case "discard":
      if (editing) requestConfirm("discard");
      break;
    case "undo":
      if (editing) void guarded("Undo failed", async () => versionSession.undo());
      break;
    case "redo":
      if (editing) void guarded("Redo failed", async () => versionSession.redo());
      break;
    case "create":
      void guarded("Create", () => editorBridge.create());
      break;
    case "modify":
      void guarded("Modify", () => editorBridge.modify());
      break;
    // Parcels are split and merged with Parcel Fabric operations (lineage kept); other layers use the Editor.
    // In a LAIS transaction's version only the transaction's own kind of edit, on its UPIs, gets this far.
    case "split":
      if (onlyParcelsSelected(ed.selection))
        void guarded("Split", async () => {
          await assertParcelOperation("divide", selectedParcelIds());
          useEditing.getState().patch({ divideParcelOpen: true });
        });
      else void guarded("Split", () => editorBridge.split());
      break;
    case "merge":
      if (onlyParcelsSelected(ed.selection))
        void guarded("Merge", async () => {
          await assertParcelOperation("merge", selectedParcelIds());
          useEditing.getState().patch({ mergeParcelsOpen: true });
        });
      else void guarded("Merge", () => editorBridge.merge());
      break;
    case "delete": {
      const notAllowed = commandProblem("delete");
      if (!editing) app.notify("warning", "Delete", "Start editing first.");
      else if (!ed.selection.length) app.notify("warning", "Delete", "Select the features to delete first.");
      else if (notAllowed) app.notify("warning", "Delete", notAllowed);
      else requestConfirm("delete-selected");
      break;
    }
    case "versions":
      ed.patch({ versionDialogOpen: true });
      break;

    // ---- workspace
    case "toggle-left":
      app.setPref("leftOpen", !app.leftOpen);
      break;
    case "toggle-right":
      app.setPref("rightOpen", !app.rightOpen);
      break;
    case "toggle-bottom":
      app.setPref("bottomOpen", !app.bottomOpen);
      break;
    case "help":
      app.setDialog("shortcuts", true);
      break;
    case "escape":
      if (isEditorWorkflowActive()) {
        void editorBridge.cancel();
        break;
      }
      app.setTool("explore");
      selectionService.cancelDraw();
      if (manualSplit.drawing) manualSplit.cancel();
      ctrl.clearHighlight();
      ctrl.clearMarkers();
      app.showProperties({ kind: "none" });
      break;
  }
}
