import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { confirmationMatchesEditor, executePreparedProjectUpdate } from "../src/pages/Kepler/durable-save-controller.ts";
import { savePresentation, scheduleNoticeExpiry } from "../src/pages/Kepler/components/map-notice/map-save-feedback.ts";
import { memoryStore, snapshot, status, published } from "./helpers/durable-save-browser-fixtures.mjs";
const component = await readFile(new URL("../src/pages/Kepler/components/maono-save-button.tsx", import.meta.url), "utf8");
const adapter = await readFile(new URL("../src/pages/Kepler/engine-adapter/KeplerEngineAdapterProvider.tsx", import.meta.url), "utf8");

for (const [tone, duration] of [["success", 3000], ["error", 5000]]) {
  test(`map save ${tone} expires once at ${duration}ms and leaves the operation state intact`, t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const event = Object.freeze({ route: "user:org:project", tone, message: "Resultado" });
    const state = savePresentation(event, event.route, true);
    assert.equal(state.notice, event);
    assert.equal(state.inline, "");
    const dismissed = [];
    const cancel = scheduleNoticeExpiry(state.notice, notice => dismissed.push(notice));
    t.mock.timers.tick(duration - 1);
    assert.deepEqual(dismissed, []);
    t.mock.timers.tick(1);
    assert.deepEqual(dismissed, [event]);
    t.mock.timers.tick(duration);
    assert.equal(dismissed.length, 1);
    assert.equal(state.tone, tone);
    cancel();
  });
}

test("a new operation with identical text owns a fresh timer and cleanup cancels its expiry", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = { route: "user:org:project", tone: "error", message: "Tente novamente." };
  const next = { ...first };
  const dismissed = [];
  const start = event => scheduleNoticeExpiry(event, notice => dismissed.push(notice));
  const cancelFirst = start(first);
  t.mock.timers.tick(4999);
  cancelFirst();
  start(next);
  t.mock.timers.tick(4999);
  assert.equal(dismissed.length, 0);
  t.mock.timers.tick(1);
  assert.equal(dismissed[0], next);
  const unmount = start({ ...next });
  unmount();
  t.mock.timers.tick(6000);
  assert.equal(dismissed.length, 1);
});

test("newer edits and creation retain inline feedback while a different account or map sees none", () => {
  const warning = { route: "user:org:project", tone: "warning", message: "Há alterações ainda não salvas." };
  assert.deepEqual(savePresentation(warning, warning.route, true), {
    notice: null, inline: warning.message, tone: "warning",
  });
  const error = { ...warning, tone: "error", message: "Tente novamente." };
  assert.deepEqual(savePresentation(error, error.route, false), {
    notice: null, inline: error.message, tone: "error",
  });
  for (const route of ["other:org:project", "user:other:project", "user:org:other"]) {
    assert.deepEqual(savePresentation(error, route, true), { notice: null, inline: "", tone: null });
  }
});

test("late local edits and reload editor generations are never marked clean by old receipt", async () => {
  const value = await snapshot();
  assert.equal(confirmationMatchesEditor(value, "editor-one", 2), true);
  assert.equal(confirmationMatchesEditor(value, "editor-one", 3), false);
  assert.equal(confirmationMatchesEditor(value, "editor-two", 2), false);
  await executePreparedProjectUpdate({ snapshot: value, store: memoryStore(), fetchImpl: async () => published(value) });
  assert.equal(confirmationMatchesEditor(value, "editor-one", 3), false);
});
test("conflict and forbidden responses keep bytes, base revision, and live draft separate", async () => {
  for (const reply of [status("CONFLICT"), new Response(JSON.stringify({ ok: false }), { status: 403 })]) {
    const value = await snapshot(); const store = memoryStore(); const draft = { editedAfterClick: true };
    await assert.rejects(executePreparedProjectUpdate({ snapshot: value, store, fetchImpl: async () => reply }));
    assert.deepEqual(draft, { editedAfterClick: true }); assert.equal((await store.get(value.key)).expectedConfigRevision, 7); assert.ok((await store.get(value.key)).serialized.body);
  }
});
test("save UI cannot refresh/remount the map after success, conflict or permission failure", () => {
  assert.doesNotMatch(component, /\brefresh\s*\(/);
  assert.match(component, /canAdvanceOwnSaveBase\(snapshot, editorSessionId\.current, expectedRevisionRef\.current.revision, result.data\)/);
  assert.match(component, /confirmationMatchesEditor\(snapshot, editorSessionId\.current, editGeneration\.current\)/);
  assert.match(component, /currentRevision === revision/);
  assert.match(component, /o projeto foi alterado/);
  assert.doesNotMatch(component, /Exportar tentativa|Verificar tentativa anterior/);
});
test("engine clean status is generation guarded for both normal and analysis saves", () => {
  assert.match(adapter, /detail\?\.snapshotMatchesCurrent === true\) markClean\(\)/);
  assert.match(adapter, /result\.snapshotMatchesCurrent === true\) markClean\(\)/);
});

test("reviewed terminal snapshot may be archived without erasing bytes or rebasing a new save", async () => {
  const { archiveReviewedSaveSnapshot, isPendingSaveSnapshot } = await import("../src/pages/Kepler/durable-save-store.ts");
  const value = await snapshot(); const store = memoryStore();
  await assert.rejects(executePreparedProjectUpdate({ snapshot: value, store, fetchImpl: async () => status("CONFLICT") }));
  const conflicted = await store.get(value.key); await archiveReviewedSaveSnapshot(store, conflicted);
  const archived = await store.get(value.key); assert.equal(isPendingSaveSnapshot(archived), false); assert.ok(archived.serialized.body); assert.equal(archived.expectedConfigRevision, 7);
  const newSave = await snapshot({ expectedConfigRevision: 9, editorSessionId: "after-intentional-reload" });
  assert.notEqual(newSave.manifest.operationId, archived.manifest.operationId); assert.equal(newSave.expectedConfigRevision, 9); assert.equal(isPendingSaveSnapshot(newSave), true);
  assert.doesNotMatch(component, /archiveReviewedSaveSnapshot/);
});

test("modal close, add-data/sidebar UI and map canvas size do not advance edit generation", async () => {
  const { createSaveEditGeneration } = await import("../src/pages/Kepler/save-edit-generation.ts");
  const initial = { visState: { datasets: {}, layers: [], filters: [] }, mapState: { longitude: 1, latitude: 2, zoom: 3, width: 100 }, mapStyle: { styleType: "dark" }, uiState: { currentModal: "save", activeSidePanel: "layer", mapControls: { mapLegend: { active: true, settings: { position: "top" } } } } };
  const observer = createSaveEditGeneration(initial);
  const uiOnly = { ...initial, mapState: { ...initial.mapState, width: 200 }, uiState: { ...initial.uiState, currentModal: null, activeSidePanel: "addData", notifications: ["done"], exportImage: { imageDataUri: "data:image/png;base64,test" } } };
  assert.equal(observer.observe(uiOnly), 0);
  const value = await snapshot({ editGeneration: 0 });
  assert.equal(confirmationMatchesEditor(value, "editor-one", observer.generation), true, "modal-close receipt may advance the next expected revision");
  assert.equal(observer.observe({ ...uiOnly, visState: { ...uiOnly.visState, layers: [{ color: "edited" }] } }), 1);
  assert.equal(confirmationMatchesEditor(value, "editor-one", observer.generation), false);
  assert.equal(observer.observeExtensionChange(), 2);
});

test("only the current editor's own contiguous receipt can advance the next base with newer edits", async () => {
  const { canAdvanceOwnSaveBase } = await import("../src/pages/Kepler/durable-save-controller.ts");
  const { receipt } = await import("./helpers/durable-save-browser-fixtures.mjs");
  const value = await snapshot();
  const data = { operation: { receipt: receipt(value), currentRevision: 8 } };
  assert.equal(canAdvanceOwnSaveBase(value, "editor-one", 7, data), true);
  assert.equal(confirmationMatchesEditor(value, "editor-one", 3), false, "later edits are not marked Saved");
  assert.equal(canAdvanceOwnSaveBase(value, "another-editor", 7, data), false);
  assert.equal(canAdvanceOwnSaveBase(value, "editor-one", 8, data), false, "late callback cannot lower or replace a newer base");
  assert.equal(canAdvanceOwnSaveBase(value, "editor-one", 7, { operation: { ...data.operation, currentRevision: 9 } }), false, "never rebase on another writer");
  assert.equal(canAdvanceOwnSaveBase(value, "editor-one", 7, { operation: { receipt: receipt(value, 9), currentRevision: 9 } }), false);
});
