// Unit tests for the limits of a LAIS transaction's version (no map, no server): npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allowedOperations,
  dependentRule,
  isKnownType,
  operationProblem,
  parcelsProblem,
  scopeApplies,
  updatesProblem,
} from "../../src/gis/version-management/transactionRules.ts";

const scopeOf = (type, upis) => ({ versionGuid: "{AAAA}", versionName: `svc.${type}-X-20261201`, transactionId: "LAIS-1", type, upis, recordName: `${type}-X-20261201` });
const parcel = (objectId, upi, extra = {}) => ({ objectId, upi, own: false, retired: false, ...extra });

const SUB = scopeOf("Subdivision", ["1/02/13/02/1001"]);
const MERGE = scopeOf("Merge", ["1/02/13/02/1001", "1/02/13/02/1002"]);
const CORRECT = scopeOf("CorrectBoundaries", ["1/02/13/02/1001"]);
const PLOT = scopeOf("CreatePlot", []);

test("each transaction type allows only its own kind of operation", () => {
  assert.deepEqual(allowedOperations("Subdivision"), ["divide", "manual-split"]);
  assert.deepEqual(allowedOperations("Merge"), ["merge"]);
  assert.deepEqual(allowedOperations("CorrectBoundaries"), ["modify-target"]);
  assert.deepEqual(allowedOperations("CreatePlot"), ["create-parcel", "modify-target", "delete-own"]);
  assert.deepEqual(allowedOperations("Something"), [], "an unknown type allows nothing");
  assert.ok(isKnownType("Merge") && !isKnownType("merge") && !isKnownType(null));
});

test("a Subdivision may divide, but not merge, retire, create or change an existing parcel", () => {
  assert.equal(operationProblem(SUB, "divide"), null);
  assert.equal(operationProblem(SUB, "manual-split"), null);
  for (const op of ["merge", "retire", "create-parcel", "modify-target", "delete-own"]) {
    assert.match(operationProblem(SUB, op), /Subdivision transaction LAIS-1/, op);
  }
  assert.match(operationProblem(SUB, "merge"), /Merging parcels is not part of it/);
});

test("a Merge may only merge; a CorrectBoundaries only change; a CreatePlot create", () => {
  assert.equal(operationProblem(MERGE, "merge"), null);
  assert.ok(operationProblem(MERGE, "divide"));
  assert.equal(operationProblem(CORRECT, "modify-target"), null);
  assert.ok(operationProblem(CORRECT, "merge") && operationProblem(CORRECT, "divide") && operationProblem(CORRECT, "create-parcel"));
  assert.equal(operationProblem(PLOT, "create-parcel"), null);
  assert.ok(operationProblem(PLOT, "merge") && operationProblem(PLOT, "divide"));
});

test("an unrecognised type allows nothing, and says so", () => {
  const odd = scopeOf("Mystery", ["1/02/13/02/1001"]);
  assert.match(operationProblem(odd, "divide"), /not recognised/);
});

test("only the transaction's UPI can be divided; any other parcel is refused by name", () => {
  assert.equal(parcelsProblem(SUB, "divide", [parcel(1, "1/02/13/02/1001")]), null);
  const problem = parcelsProblem(SUB, "divide", [parcel(2, "1/02/13/02/1099")]);
  assert.match(problem, /1\/02\/13\/02\/1099 is not part of the Subdivision transaction LAIS-1/);
  assert.match(problem, /may only edit 1\/02\/13\/02\/1001/);
});

test("a parcel without a UPI that is not the transaction's own is refused", () => {
  assert.match(parcelsProblem(SUB, "divide", [parcel(7, null)]), /a parcel without UPI \(OBJECTID 7\)/);
});

test("the right operation on the wrong parcel and the wrong operation on the right parcel are both refused", () => {
  assert.ok(parcelsProblem(SUB, "merge", [parcel(1, "1/02/13/02/1001")]), "wrong operation");
  assert.ok(parcelsProblem(MERGE, "merge", [parcel(1, "1/02/13/02/1001"), parcel(2, "1/02/13/02/1099")]), "wrong parcel");
  assert.equal(parcelsProblem(MERGE, "merge", [parcel(1, "1/02/13/02/1001"), parcel(2, "1/02/13/02/1002")]), null);
});

test("a retired (historic) parcel is never editable, even with the transaction's UPI", () => {
  assert.ok(parcelsProblem(SUB, "divide", [parcel(1, "1/02/13/02/1001", { retired: true })]));
  assert.ok(updatesProblem(CORRECT, [parcel(1, "1/02/13/02/1001", { retired: true })]));
});

test("the parts a Subdivision created can be divided again; a Merge's parents cannot be replaced by its own result", () => {
  const part = parcel(10, null, { own: true });
  assert.equal(parcelsProblem(SUB, "divide", [part]), null, "split a new part again for more parts");
  assert.ok(parcelsProblem(MERGE, "merge", [parcel(11, null, { own: true })]), "merge takes the listed UPIs, not its own result");
});

test("changing parcels: own work always, existing parcels only for CorrectBoundaries / CreatePlot and only the listed UPIs", () => {
  const own = parcel(10, null, { own: true });
  for (const scope of [SUB, MERGE, CORRECT, PLOT]) assert.equal(updatesProblem(scope, [own]), null, `${scope.type}: giving its own parcel a UPI`);

  assert.ok(updatesProblem(SUB, [parcel(1, "1/02/13/02/1001")]), "a Subdivision does not edit the parcel directly");
  assert.ok(updatesProblem(MERGE, [parcel(1, "1/02/13/02/1001")]));
  assert.equal(updatesProblem(CORRECT, [parcel(1, "1/02/13/02/1001")]), null);
  assert.match(updatesProblem(CORRECT, [parcel(2, "1/02/13/02/1099")]), /1\/02\/13\/02\/1099 is not part of the CorrectBoundaries transaction/);
  assert.ok(updatesProblem(PLOT, [parcel(2, "1/02/13/02/1099")]));
});

test("one refused parcel among allowed ones refuses the whole edit, naming only the refused one", () => {
  const problem = updatesProblem(CORRECT, [parcel(1, "1/02/13/02/1001"), parcel(2, "1/02/13/02/1099")]);
  assert.match(problem, /^1\/02\/13\/02\/1099 is not part of/);
});

test("deleting: only parcels the transaction's own record created, and only for a CreatePlot", () => {
  assert.equal(parcelsProblem(PLOT, "delete-own", [parcel(5, null, { own: true })]), null);
  assert.match(parcelsProblem(PLOT, "delete-own", [parcel(6, "1/02/13/02/1001")]), /Only parcels created by this transaction's record can be deleted/);
  assert.ok(parcelsProblem(SUB, "delete-own", [parcel(5, null, { own: true })]), "a Subdivision does not delete parcels");
  assert.ok(parcelsProblem(CORRECT, "retire", [parcel(1, "1/02/13/02/1001")]), "retiring is never part of a transaction by hand");
});

test("a CreatePlot may create without naming any parcel", () => {
  assert.equal(parcelsProblem(PLOT, "create-parcel", []), null);
  assert.ok(parcelsProblem(CORRECT, "create-parcel", []));
});

test("parcel lines and points: a Subdivision and a Merge change them only through the operation; a boundary correction only at its parcels", () => {
  assert.equal(dependentRule(SUB).rule, "deny");
  assert.match(dependentRule(SUB).message, /Subdivision transaction LAIS-1/);
  assert.equal(dependentRule(MERGE).rule, "deny");
  assert.equal(dependentRule(CORRECT).rule, "spatial");
  assert.equal(dependentRule(PLOT).rule, "own");
});

test("a scope applies only to the version it was read for", () => {
  assert.equal(scopeApplies(SUB, "{aaaa}"), true, "braces and case do not matter");
  assert.equal(scopeApplies(SUB, "AAAA"), true);
  assert.equal(scopeApplies(SUB, "{BBBB}"), false, "another version is not limited");
  assert.equal(scopeApplies(null, "{AAAA}"), false);
  assert.equal(scopeApplies(SUB, null), false);
});
