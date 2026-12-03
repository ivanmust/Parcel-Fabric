import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useMapView, useLayerRegistryVersion } from "../../hooks/useMapController";
import { useEditing, isDefaultVersion } from "../../stores/editingStore";
import { useApp } from "../../stores/appStore";
import { layerRegistry } from "../../gis/layers/layerRegistry";
import { versionSession } from "../../gis/version-management/versionSession";
import { recordService, recordsLayer, type RecordRow } from "../../gis/parcel-fabric/recordService";
import { createSnappingOptions } from "../../gis/editing/snapping";
import { registerEditor, isLayerEditable, type EditorElement } from "../../gis/editing/editorBridge";
import { runCommand } from "../../app/commands";
import { calciteInput } from "../../utils/calciteInput";
import { parcelFabricService, type TopologyProblem } from "../../gis/parcel-fabric/parcelFabricService";
import { getMapController } from "../../gis/map/MapController";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { ErrorNotice } from "../common/ErrorNotice";
import { editorLayerFlags } from "../../gis/version-management/transactionScope";
import { zoomToTransactionParcels } from "../../gis/version-management/openVersion";
import { isKnownType, scopeApplies, TYPE_SUMMARY, type TransactionType } from "../../gis/version-management/transactionRules";

export function EditingPanel() {
  useLayerRegistryVersion();
  const view = useMapView();
  const user = useApp((s) => s.user);
  const session = useEditing((s) => s.session);
  const current = useEditing((s) => s.current);
  const defaultVersion = useEditing((s) => s.defaultVersion);
  const pending = useEditing((s) => s.pendingEdits);
  const canUndo = useEditing((s) => s.canUndo);
  const canRedo = useEditing((s) => s.canRedo);
  const busy = useEditing((s) => s.busy);
  const advancedEditing = useEditing((s) => s.advancedEditing);
  const editing = session === "editing";
  const check = versionSession.canEditCurrentVersion();

  // Editor configuration from live layer metadata.
  const scope = useEditing((s) => s.transactionScope);
  const layerInfos = useMemo(
    () =>
      layerRegistry
        .all()
        .filter((i) => i.kind === "feature")
        .map((i) => {
          // In a LAIS transaction's version the Editor offers only what the transaction allows (and each edit is checked again before it is sent).
          const limits = editorLayerFlags(i);
          if (limits) return { layer: i.layer, ...limits, enabled: isLayerEditable(i) && limits.enabled };
          // Parcels are retired or deleted through the Parcel Fabric (toolbar Delete), not by the Editor.
          return { layer: i.layer, enabled: isLayerEditable(i), deleteEnabled: i.fabricRole !== "parcel-polygon" };
        }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layerRegistry.getVersion(), scope, current?.guid],
  );
  const snappingOptions = useMemo(
    () => createSnappingOptions(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layerRegistry.getVersion()],
  );

  const editorRef = useCallback((el: EditorElement | null) => registerEditor(el), []);
  useEffect(() => () => registerEditor(null), []);

  const startEditing = () => runCommand("toggle-editing");

  return (
    <calcite-panel heading="Editing" description={current ? `Version ${current.name}` : "Version management unavailable"} loading={!!busy || undefined}>
      <calcite-action slot="header-actions-end" icon="code-branch" text="Version Manager" onClick={() => runCommand("versions")} />
      <div className="ps-panel-body">
        <section className="svc-card">
          <div className="ps-row space">
            <div style={{ minWidth: 0 }}>
              <div className="mono" style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{current?.name ?? "—"}</div>
              <div className="muted" style={{ fontSize: 12 }}>
                {session === "editing"
                  ? `Editing · ${pending} unsaved edit(s)`
                  : session === "starting"
                    ? "Starting edit session…"
                    : session === "stopping"
                      ? "Stopping…"
                      : session === "reading"
                        ? "Read-only"
                        : "Versioning unavailable"}
              </div>
            </div>
            <calcite-chip scale="s" kind={editing ? "brand" : "neutral"} icon={editing ? "pencil" : "lock"} label="Session">
              {editing ? "Editing" : "Reading"}
            </calcite-chip>
          </div>
          {!editing ? (
            <>
              {isDefaultVersion({ current, defaultVersion }) && (
                <calcite-notice open kind="warning" scale="s" icon="information">
                  <div slot="message">
                    You are on the default version. Create or switch to a named version to edit safely, then reconcile & post.
                  </div>
                </calcite-notice>
              )}
              <div className="ps-row" style={{ gap: 6, flexWrap: "wrap" }}>
                <calcite-button scale="s" icon-start="pencil-mark" disabled={!check.ok || session !== "reading" || undefined} onClick={startEditing}>
                  Start editing
                </calcite-button>
                <calcite-button scale="s" appearance="outline" icon-start="code-branch" onClick={() => runCommand("versions")}>
                  Versions…
                </calcite-button>
              </div>
              {!check.ok &&
                (advancedEditing === "no" ? (
                  <calcite-notice open kind="warning" scale="s" icon="key">
                    <div slot="title">Advanced Editing licence required</div>
                    <div slot="message">{check.reason}</div>
                  </calcite-notice>
                ) : (
                  <div className="muted" style={{ fontSize: 12 }}>{check.reason}</div>
                ))}
            </>
          ) : (
            <div className="ps-row" style={{ gap: 4, flexWrap: "wrap" }}>
              <calcite-button scale="s" icon-start="save" disabled={!pending || !!busy || undefined} onClick={() => runCommand("save")}>
                Save
              </calcite-button>
              <calcite-button scale="s" appearance="outline" kind="danger" icon-start="reset" disabled={!pending || !!busy || undefined} onClick={() => runCommand("discard")}>
                Discard
              </calcite-button>
              <calcite-action icon="undo" text="Undo (Ctrl+Z)" scale="s" disabled={!canUndo || undefined} onClick={() => runCommand("undo")} />
              <calcite-action icon="redo" text="Redo (Ctrl+Y)" scale="s" disabled={!canRedo || undefined} onClick={() => runCommand("redo")} />
              <span className="ps-grow" />
              <calcite-button scale="s" appearance="transparent" icon-start="stop" onClick={() => runCommand("toggle-editing")}>
                Stop
              </calcite-button>
            </div>
          )}
        </section>

        <TransactionCard />
        {recordsLayer() && <ActiveRecordCard editing={editing} />}
        {!!layerRegistry.byRole("parcel-polygon") && <ParcelFabricCard key={current?.guid} />}

        {editing && !user?.permissions.includes("features:edit") && (
          <calcite-notice open kind="warning" scale="s">
            <div slot="message">Your role does not include editing.</div>
          </calcite-notice>
        )}
      </div>

      {editing && view && (
        <arcgis-editor
          ref={editorRef as never}
          view={view}
          layerInfos={layerInfos as never}
          snappingOptions={snappingOptions}
          selectionManager={view.selectionManager}
          syncViewSelection
          tooltipOptions={{ enabled: true, inputEnabled: true } as never}
          labelOptions={{ enabled: true } as never}
          hideSplitButton
          hideMergeButton
        />
      )}
      {editing && (
        <div className="ps-panel-body" style={{ paddingTop: 0 }}>
          <calcite-notice open kind="brand" scale="s" icon="parcel-layer">
            <div slot="message">
              Standard edits to Parcel Fabric layers are stored in this version and stamped with the active record. Parcel Fabric operations
              (build, merge, divide) use the ParcelFabricServer and need the ArcGIS Advanced Editing licence.
            </div>
          </calcite-notice>
        </div>
      )}
    </calcite-panel>
  );
}

/** The LAIS transaction this version is for, and what it allows: nothing else in the version can be edited. */
function TransactionCard() {
  const scope = useEditing((s) => s.transactionScope);
  const failed = useEditing((s) => s.transactionScopeError);
  const current = useEditing((s) => s.current);
  const { busy, error, run } = useAsyncAction();
  if (failed)
    return (
      <calcite-notice open kind="danger" scale="s" icon="exclamation-mark-triangle">
        <div slot="title">LAIS transaction not read</div>
        <div slot="message">{failed}</div>
      </calcite-notice>
    );
  if (!scope || !scopeApplies(scope, current?.guid)) return null;
  const known = isKnownType(scope.type);
  return (
    <section className="svc-card" id="transaction-card">
      <div className="ps-row space">
        <strong style={{ fontSize: 13 }}>LAIS transaction</strong>
        <calcite-chip scale="s" kind={known ? "brand" : "neutral"} label="Transaction type">
          {scope.type}
        </calcite-chip>
      </div>
      <div className="kv">
        <div className="k">Transaction</div>
        <div className="mono" style={{ overflowWrap: "anywhere" }}>{scope.transactionId}</div>
        <div className="k">{scope.upis.length > 1 ? "UPIs" : "UPI"}</div>
        <div className="mono" style={{ overflowWrap: "anywhere" }}>{scope.upis.length ? scope.upis.join(", ") : "none (a new plot)"}</div>
        <div className="k">Allowed</div>
        <div style={{ fontSize: 12.5 }}>{known ? TYPE_SUMMARY[scope.type as TransactionType] : "Nothing: the transaction type is not recognised."}</div>
      </div>
      <div className="muted" style={{ fontSize: 12 }}>Every other parcel, and every other kind of edit, is refused in this version.</div>
      {scope.upis.length > 0 && (
        <calcite-button scale="s" appearance="outline" icon-start="zoom-to-object" loading={!!busy || undefined} onClick={() => void run(() => zoomToTransactionParcels(scope), "Zooming")}>
          Zoom to the parcel
        </calcite-button>
      )}
      <ErrorNotice message={error} />
    </section>
  );
}

type ValidationStatus = Awaited<ReturnType<typeof parcelFabricService.validationStatus>>;

/** The parcels at an error, short enough for a list row. */
function parcelSummary(p: TopologyProblem): string {
  if (p.dirty) return "Not validated";
  if (p.parcels === null) return "Parcels unknown";
  if (!p.parcels.length) return "No parcel";
  const shown = p.parcels.slice(0, 2).join(", ");
  return p.parcels.length > 2 ? `${shown} +${p.parcels.length - 2} more` : shown;
}

/** Parcel Fabric tools for the edit session: topology validation of the current map view. */
function ParcelFabricCard() {
  const session = useEditing((s) => s.session);
  const editing = session === "editing";
  const inDefault = useEditing(isDefaultVersion);
  const canChange = editing && !inDefault;
  const fabricOps = useEditing((s) => s.fabricOpsInSession);
  const [status, setStatus] = useState<ValidationStatus | null>(null);
  const [selected, setSelected] = useState<TopologyProblem | null>(null);
  const { busy, error, run } = useAsyncAction();
  // A result no longer holds after Save, Discard, or starting or stopping editing.
  useEffect(() => {
    setStatus(null);
    setSelected(null);
  }, [session]);
  // Every listed error is drawn on the map in red until the next check (dirty areas are not errors).
  useEffect(() => {
    const geometries = (status?.problems ?? []).flatMap((p) => (!p.dirty && p.geometry ? [p.geometry] : []));
    getMapController().showTopologyErrors(geometries);
  }, [status]);
  useEffect(() => () => getMapController().showTopologyErrors([]), []);

  /** Zoom to an error and show what is wrong. The app only shows errors: the surveyor corrects them. */
  const showProblem = (problem: TopologyProblem) =>
    run(async () => {
      setSelected(problem);
      const ctrl = getMapController();
      if (!ctrl.view) throw new Error("The map is not ready.");
      const geometry = problem.geometry ?? (await parcelFabricService.problemGeometry(problem, ctrl.view.spatialReference));
      if (!geometry) throw new Error("That error no longer exists. Check errors again.");
      await ctrl.showOutline(geometry);
    }, "Zooming to the error");

  const area = () => {
    const extent = getMapController().view?.extent;
    if (!extent) throw new Error("The map is not ready.");
    return extent.clone();
  };
  const check = () => run(async () => setStatus(await parcelFabricService.validationStatus(area())), "Checking");
  const validate = () =>
    run(async () => {
      const extent = area();
      await parcelFabricService.validate(extent);
      setStatus(await parcelFabricService.validationStatus(extent));
      useApp.getState().notify("success", "Topology validated", "The map view was validated in this version.");
    }, "Validating");
  /** Open "Assign UPIs" for current parcels in the map view that have no valid UPI. */
  const assignMissing = () =>
    run(async () => {
      const ids = await parcelFabricService.parcelsWithoutUpi(area());
      if (!ids.length) useApp.getState().notify("info", "Every parcel in this map view has a UPI");
      else useEditing.getState().patch({ assignUpiTargets: ids, assignUpiFrom: [] });
    }, "Finding parcels without UPI");
  const errorTotal = status ? status.errors.reduce((n, e) => n + e.count, 0) : 0;

  return (
    <section className="svc-card" id="parcel-fabric-card">
      <div className="ps-row space">
        <strong>Parcel Fabric</strong>
        {busy && <calcite-loader inline label={busy} scale="s" />}
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>
        Merge and Split on parcels use Parcel Fabric operations: the original parcels are retired by the active record and kept as history.
      </p>
      <div className="ps-row" style={{ gap: 6, flexWrap: "wrap" }}>
        <calcite-button scale="s" icon-start="check-shield" disabled={!!busy || !canChange || undefined} onClick={() => void validate()}>
          Validate this map view
        </calcite-button>
        <calcite-button scale="s" appearance="outline" icon-start="refresh" disabled={!!busy || undefined} onClick={() => void check()}>
          Check errors
        </calcite-button>
        <calcite-button scale="s" appearance="outline" icon-start="tag" disabled={!!busy || !editing || undefined} onClick={() => void assignMissing()}>
          Assign UPIs
        </calcite-button>
      </div>
      {!canChange && (
        <div className="muted" id="validate-requirement" style={{ fontSize: 12 }}>
          {inDefault ? "To validate, switch to a named version and start editing." : "Start editing to validate."} Check errors works without editing.
        </div>
      )}
      {status && (
        <div className="kv" id="parcel-fabric-status">
          <div className="k">Dirty areas</div>
          <div>{status.dirtyAreas === 0 ? "None (validated)" : `${status.dirtyAreas} not yet validated`}</div>
          {status.errors.map((e) => (
            <Fragment key={e.layerKey}>
              <div className="k">{e.name}</div>
              <div>{e.count}</div>
            </Fragment>
          ))}
          <div className="k">Total errors</div>
          <div>{errorTotal === 0 ? "None" : errorTotal}</div>
          {status.elsewhere > 0 && (
            <>
              <div className="k">Outside this view</div>
              <div>{status.elsewhere} more error(s): zoom out and check again</div>
            </>
          )}
        </div>
      )}
      {status && status.problems.length > 0 && (
        <calcite-list id="parcel-fabric-problems" label="Errors in this map view" scale="s" style={{ maxHeight: 240, overflow: "auto" }}>
          {status.problems.map((p) => (
            <calcite-list-item
              key={`${p.layerKey}:${p.objectId}`}
              label={p.label}
              description={`${parcelSummary(p)} · ${p.explanation.what}`}
              selected={(selected?.layerKey === p.layerKey && selected.objectId === p.objectId) || undefined}
              onClick={() => void showProblem(p)}
            />
          ))}
        </calcite-list>
      )}
      {selected && (
        <div className="svc-card" id="topology-error-detail" style={{ padding: 8 }}>
          <div className="ps-row space">
            <strong style={{ fontSize: 13 }}>{selected.label}</strong>
            <calcite-action icon="x" text="Close" scale="s" onClick={() => setSelected(null)} />
          </div>
          <div style={{ fontSize: 12, marginTop: 4 }}>{selected.explanation.what}</div>
          {!selected.dirty && (
            <div style={{ fontSize: 12, marginTop: 6 }}>
              <span className="muted">Parcels: </span>
              {selected.parcels === null ? "could not be read" : selected.parcels.length ? selected.parcels.join(", ") : "none (no parcel at this error)"}
            </div>
          )}
          <div style={{ fontSize: 12, marginTop: 6 }}>
            <span className="muted">To check: </span>
            {selected.explanation.check}
          </div>
          <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
            {selected.detail}. The app only shows errors; correcting the parcels is the surveyor's responsibility.
          </div>
        </div>
      )}
      {status && status.dirtyAreas > 0 && (
        <div className="muted" style={{ fontSize: 12 }}>Parts of this view are not validated yet, so their errors can't be known. Validate to find them.</div>
      )}
      {fabricOps > 0 && (
        <calcite-notice open kind="brand" scale="s" icon="information">
          <div slot="message">Undo isn't available after a Parcel Fabric operation. Use Discard to roll back everything since the last save.</div>
        </calcite-notice>
      )}
      <ErrorNotice message={error} />
    </section>
  );
}

function ActiveRecordCard({ editing }: { editing: boolean }) {
  const active = useEditing((s) => s.activeRecord);
<<<<<<< HEAD
  const currentVersion = useEditing((s) => s.current?.name);
  const kglRecordVersion = useEditing((s) => s.kglRecordVersion);
=======
  const autoRecordFor = useEditing((s) => s.autoRecordFor);
  // A LAIS transaction's version is edited under its own record only.
  const locked = useEditing((s) => !!s.transactionScope && scopeApplies(s.transactionScope, s.current?.guid));
>>>>>>> 737836b146f8b489697b5618c8cc366c5760b72e
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<RecordRow[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: "", recordType: "", date: new Date().toISOString().slice(0, 10) });
  const { isBusy, error, setError, run } = useAsyncAction();
  const layer = recordsLayer();
  const typeDomain = layer?.getFieldDomain("recordtype");

  useEffect(() => {
    let stale = false;
    const h = setTimeout(() => {
      recordService
        .search(query)
        .then((r) => !stale && setRows(r))
        .catch((e: Error) => !stale && setError(e.message));
    }, 300);
    return () => {
      stale = true;
      clearTimeout(h);
    };
  }, [query, active, setError]);

  const create = () =>
    run(async () => {
      const row = await recordService.create({
        name: form.name,
        recordType: form.recordType === "" ? null : Number(form.recordType),
        recordedDate: form.date ? new Date(form.date) : null,
      });
      recordService.setActive({ objectId: row.objectId, globalId: row.globalId, name: row.name });
      useApp.getState().notify("success", "Record created and activated", row.name);
      setCreating(false);
      setForm({ ...form, name: "" });
    });

  return (
    <section className="svc-card">
      <div className="ps-row space">
        <strong style={{ fontSize: 13 }}>Active parcel record</strong>
        {active && !locked && <calcite-action icon="x" text="Clear active record" scale="s" onClick={() => recordService.setActive(null)} />}
        {active && locked && <calcite-icon icon="lock" scale="s" text-label="Locked to the LAIS transaction" />}
      </div>
      {active ? (
        <div>
          <div style={{ fontWeight: 600 }}>{active.name}</div>
          <div className="mono muted" style={{ fontSize: 11 }}>{active.globalId}</div>
        </div>
      ) : (
        <div className="muted" style={{ fontSize: 12 }}>None – new fabric features will have no CreatedByRecord.</div>
      )}
      <calcite-input-text
        scale="s"
        icon="search"
        clearable
        placeholder="Find a record by name"
        value={query}
        oncalciteInputTextInput={(e) => setQuery((e.target as HTMLElement & { value: string }).value)}
      />
      {rows && rows.length > 0 && (
        <calcite-list label="Records" scale="s" selection-mode="single-persist" style={{ maxHeight: 180, overflow: "auto" }}>
          {rows.map((r) => (
            <calcite-list-item
              key={r.objectId}
              label={r.name}
              description={[r.recordType, r.recordedDate ? new Date(r.recordedDate).toLocaleDateString("en-GB") : null, r.parcelCount != null ? `${r.parcelCount} parcels` : null]
                .filter(Boolean)
                .join(" · ")}
              onClick={() => recordService.setActive({ objectId: r.objectId, globalId: r.globalId, name: r.name })}
              selected={active?.globalId === r.globalId || undefined}
            >
              {active?.globalId === r.globalId && <calcite-icon slot="content-end" icon="check" scale="s" />}
            </calcite-list-item>
          ))}
        </calcite-list>
      )}
      {rows && rows.length === 0 && <div className="muted" style={{ fontSize: 12 }}>No records match.</div>}
      {editing && autoRecordFor && (
        <div className="muted" style={{ fontSize: 12 }}>
          Created automatically from LAIS transaction {autoRecordFor}. It is the active record for this version.
        </div>
      )}
      {locked && (
        <div className="muted" style={{ fontSize: 12 }}>
          Locked: this version belongs to a LAIS transaction, so its own record is the only one that can be active.
        </div>
      )}
      {editing &&
        !autoRecordFor &&
        !locked &&
        (creating ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <calcite-label scale="s" style={{ margin: 0 }}>
              Record name (legal document reference)
              <calcite-input-text scale="s" value={form.name} oncalciteInputTextInput={calciteInput((name) => setForm((f) => ({ ...f, name })))} />
            </calcite-label>
            {typeDomain?.type === "coded-value" && (
              <calcite-label scale="s" style={{ margin: 0 }}>
                Record type
                <calcite-select scale="s" label="Record type" oncalciteSelectChange={(e) => setForm({ ...form, recordType: (e.target as HTMLElement & { value: string }).value })}>
                  <calcite-option value="">—</calcite-option>
                  {typeDomain.codedValues.map((cv) => (
                    <calcite-option key={String(cv.code)} value={String(cv.code)} selected={String(cv.code) === form.recordType || undefined}>
                      {cv.name}
                    </calcite-option>
                  ))}
                </calcite-select>
              </calcite-label>
            )}
            <calcite-label scale="s" style={{ margin: 0 }}>
              Recorded date
              <calcite-input-date-picker scale="s" value={form.date} oncalciteInputDatePickerChange={(e) => setForm({ ...form, date: String((e.target as HTMLElement & { value: string }).value ?? "") })} />
            </calcite-label>
            <div className="ps-row" style={{ gap: 6 }}>
              <calcite-button scale="s" loading={isBusy || undefined} disabled={!form.name.trim() || undefined} onClick={() => void create()}>
                Create & activate
              </calcite-button>
              <calcite-button scale="s" appearance="transparent" onClick={() => setCreating(false)}>
                Cancel
              </calcite-button>
            </div>
          </div>
        ) : currentVersion && kglRecordVersion === currentVersion ? null : (
          <calcite-button scale="s" appearance="outline" icon-start="plus" onClick={() => setCreating(true)}>
            New record
          </calcite-button>
        ))}
      <ErrorNotice message={error} onClose={() => setError(null)} />
    </section>
  );
}
